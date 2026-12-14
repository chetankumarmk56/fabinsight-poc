# The fair test with the real judge only: every test question's right tier is the one at least two of three real-judge
# runs give (round 1 tests: the saved round 1 score plus two new runs; round 2 tests: three new runs, judge/real-judge.ts).
# Scores models (8-bit, as the app reads them) against it, shows how steady the judge is with itself, and how well the
# old helper-based fair test (fair-gold.json) matched it.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/fair-real.py name=probs.npz ...
import json, sys
from collections import Counter
import numpy as np
sys.stdout.reconfigure(encoding='utf-8')
here = 'data/experiments/finetune-2026-12-14/'
W = dict(reasoning=.3, subtasks=.25, output=.2, context=.15, input=.1)
tier = lambda d: (lambda s: 0 if s < 1.8 else 1 if s < 3.0 else 2)(round(sum(W[k] * d[k] for k in W), 2))
rows = {r['key']: r for r in json.load(open(here + 'items-v2.json', encoding='utf8'))}
real = json.load(open(here + 'judge/real-scores.json', encoding='utf8'))['runs']
helpers = json.load(open(here + 'judge/fair-gold.json', encoding='utf8'))
R1 = ('fresh', 'newtest', 'holdout', 'meaning', 'newtricky')
TESTS = R1 + ('typos', 'test2')

# Three real-judge tiers per test question; typo copies share their clean question's runs.
runs = {}
for k, r in rows.items():
    if r['split'] not in TESTS:
        continue
    t = [tier(x['dims']) for x in real.get(r['id'], [])]
    if r['split'] in R1 or r['split'] == 'typos':
        t = [tier(r['judge']['dims'])] + t
    if len(t) >= 3:
        runs[k] = t[:3]
missing = sum(1 for r in rows.values() if r['split'] in TESTS) - len(runs)
gold, settled = {}, set()
for k, t in runs.items():
    c = Counter(t).most_common()
    gold[k] = c[0][0] if c[0][1] >= 2 else sorted(t)[1]  # three different tiers: the middle one
    if c[0][1] == 3:
        settled.add(k)
keys = sorted(gold)
print(f'{len(keys)} test questions with three real-judge runs ({missing} still missing)')
print(f'judge with itself: all three agree on {100 * len(settled) / len(keys):.1f}%; one run equals the majority '
      f'{100 * np.mean([runs[k][0] == gold[k] for k in keys]):.1f}% (first run), '
      f'{100 * np.mean([runs[k][2] == gold[k] for k in keys]):.1f}% (third run); two runs agree '
      f'{100 * np.mean([runs[k][1] == runs[k][2] for k in keys]):.1f}%')
hk = [k for k in keys if k in helpers]
print(f'old fair test (helper majority) equals the real-judge majority on {100 * np.mean([helpers[k]["gold"] == gold[k] for k in hk]):.1f}% '
      f'of {len(hk)} (round 1: {100 * np.mean([helpers[k]["gold"] == gold[k] for k in hk if rows[k]["split"] != "test2"]):.1f}%, '
      f'round 2: {100 * np.mean([helpers[k]["gold"] == gold[k] for k in hk if rows[k]["split"] == "test2"]):.1f}%)')

groups = {
    'all (no typos)': [k for k in keys if rows[k]['split'] != 'typos'],
    'settled': [k for k in keys if k in settled and rows[k]['split'] != 'typos'],
    'round 1': [k for k in keys if rows[k]['split'] in R1],
    'round 1 tricky': [k for k in keys if rows[k]['split'] in ('meaning', 'newtricky')],
    'round 2': [k for k in keys if rows[k]['split'] == 'test2'],
    'round 2 general': [k for k in keys if rows[k]['split'] == 'test2' and rows[k].get('writer') == 'O'],
    'typos': [k for k in keys if rows[k]['split'] == 'typos'],
}
print('sizes: ' + ', '.join(f'{g} {len(ks)}' for g, ks in groups.items()))


def tiers(P):
    at = {k: i for i, k in enumerate(P['keys'])}
    out = {}
    for k in keys:
        i = at[k]
        d = {x: min(5, max(1, round(float((P[x][i] * np.arange(1, 6)).sum())))) for x in ('reasoning', 'subtasks', 'output')}
        d['context'] = int(P['context'][i].argmax()) + 1
        d['input'] = rows[k]['input']
        out[k] = tier(d)
    return out


models = {a.split('=')[0]: tiers(np.load(a.split('=')[1])) for a in sys.argv[1:] if '=' in a}
models['one judge run'] = {k: runs[k][2] for k in keys}  # the judge itself, one run: the ceiling
for name, t in models.items():
    print(f'{name:14s} ' + '  '.join(f'{g} {100 * np.mean([t[k] == gold[k] for k in ks]):.1f}%' for g, ks in groups.items() if ks))
names = [m for m in models if m != 'one judge run']
for a, b in zip(names, names[1:]):
    ks = groups['all (no typos)']
    oa = sum(models[a][k] == gold[k] != models[b][k] for k in ks); ob = sum(models[b][k] == gold[k] != models[a][k] for k in ks)
    print(f'question by question, {b} vs {a}: only {b} right {ob}, only {a} right {oa}')

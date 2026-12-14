# The fair test's answers: for every test question, its three opinions' tiers and the majority.
#   Round 1 tests: the real judge's saved score, helper opinion C (batches 81-84), helper opinion D (batches 85-86).
#   Round 2 tests: helper opinions A and B (from training round 2) and helper opinion C (batches 81-84).
# The right answer is the tier at least two opinions give; if all three differ, the middle one (Balanced).
# "Settled": all three give the same tier. Typo copies take their original question's answer.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/fair-build.py
import json, glob
from collections import Counter
from pathlib import Path

here = Path(__file__).resolve().parent
rows = {r['key']: r for r in json.load(open(here.parent / 'items-v2.json', encoding='utf8'))}
fkey = json.load(open(here / 'fair-key.json', encoding='utf8'))
W = dict(reasoning=.3, subtasks=.25, output=.2, context=.15, input=.1)
tier = lambda d: (lambda s: 0 if s < 1.8 else 1 if s < 3.0 else 2)(round(sum(W[k] * d[k] for k in W), 2))
helper = {}
for b in range(81, 87):
    for f in glob.glob(str(here / 'scores' / f'scores-{b}*.json')):
        for s in json.load(open(f, encoding='utf8'))['scores']:
            helper[s['id']] = s
DIMS = ('reasoning', 'subtasks', 'output', 'context')
gold, missing = {}, 0
for fid, k in fkey.items():
    r = rows[k]
    hd = lambda s: {**{x: s[x] for x in DIMS}, 'input': r['input']}
    if r['split'] == 'test2':
        opinions = [hd(v) for v in r['votes']] + ([hd(helper[f'{fid}.c'])] if f'{fid}.c' in helper else [])
        sources = ['helper A', 'helper B', 'helper C']
    else:
        opinions = [r['judge']['dims']] + [hd(helper[i]) for i in (f'{fid}.c', f'{fid}.d') if i in helper]
        sources = ['real judge', 'helper C', 'helper D']
    if len(opinions) < 3:
        missing += 1
        continue
    tiers = [tier(o) for o in opinions]
    top, n = Counter(tiers).most_common(1)[0]
    gold[k] = {'gold': top if n >= 2 else 1, 'settled': n == 3, 'tiers': tiers, 'sources': sources, 'split': r['split']}
for k, r in rows.items():
    if r['split'] == 'typos' and r['key'].replace('|typos', '|') in gold:
        gold[k] = {**gold[r['key'].replace('|typos', '|')], 'split': 'typos'}
json.dump(gold, open(here / 'fair-gold.json', 'w', encoding='utf8'))
old = [g for g in gold.values() if g['split'] not in ('test2', 'typos')]
new = [g for g in gold.values() if g['split'] == 'test2']
for name, gs in (('round 1 tests', old), ('round 2 tests', new)):
    print(f'{name}: {len(gs)} questions; all three opinions agree on {100 * sum(g["settled"] for g in gs) / len(gs):.1f}%; '
          f'first opinion equals the majority on {100 * sum(g["tiers"][0] == g["gold"] for g in gs) / len(gs):.1f}%')
print(f'{missing} questions still missing an opinion')

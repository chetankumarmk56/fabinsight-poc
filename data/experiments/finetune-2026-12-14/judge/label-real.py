# items-v4.json: items-v3.json with the real judge's score (judge/real-judge.ts, plan "train") added to every round 2
# training and validation question. Round 2 votes become: real judge (weight 3) and helpers A, B and C (weight 1
# each), so the real judge carries half the weight, as it does in round 1 (real judge 2, helpers E and F 1 each).
# Round 2 validation questions are now checked against the real judge's tier ("ref"). Round 1 rows are unchanged.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/label-real.py [real weight=3] [out=items-v4.json]
import json, sys
from collections import Counter
from pathlib import Path

here = Path(__file__).resolve().parent
w_real = float(sys.argv[1]) if len(sys.argv) > 1 else 3.0
out = sys.argv[2] if len(sys.argv) > 2 else 'items-v4.json'
rows = json.load(open(here.parent / 'items-v3.json', encoding='utf8'))
real = json.load(open(here / 'real-scores.json', encoding='utf8'))['runs']
DIMS = ('reasoning', 'subtasks', 'output', 'context')
W = dict(reasoning=.3, subtasks=.25, output=.2, context=.15, input=.1)
tier = lambda d: (lambda s: 0 if s < 1.8 else 1 if s < 3.0 else 2)(round(sum(W[k] * d[k] for k in W), 2))
missing, agree = 0, Counter()
for r in rows:
    if r['split'] not in ('train2', 'val2'):
        continue
    runs = real.get(r['id'], [])
    if not runs:
        missing += 1
        continue
    j = runs[0]
    vote = {'scenario': j['scenario'], **{k: j['dims'][k] for k in DIMS}}
    ref = tier(j['dims'])
    helpers = [v for v in r['votes'] if v.get('w', 1) == 1]
    for v in helpers:
        agree['helper'] += tier({**v, 'input': r['input']}) == ref
        agree['n'] += 1
    agree['old ref'] += r['ref'] == ref
    agree['rows'] += 1
    r['votes'] = [{**vote, 'w': w_real}] + [{**v, 'w': 1} for v in helpers]
    r['ref'] = ref
json.dump(rows, open(here.parent / out, 'w', encoding='utf8'))
print(f'{agree["rows"]} round 2 training/validation questions given the real judge\'s score ({missing} without one)')
if agree['rows']:
    print(f'a single helper gives the real judge\'s tier {100 * agree["helper"] / agree["n"]:.1f}% of the time; '
          f'the helpers\' majority {100 * agree["old ref"] / agree["rows"]:.1f}%')

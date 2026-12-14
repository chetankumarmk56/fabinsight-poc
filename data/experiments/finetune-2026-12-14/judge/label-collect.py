# items-v3.json: items-v2.json with every training and validation question's opinions as weighted votes.
#   Round 1 questions: the real judge (weight 2) and helpers E and F (weight 1 each).
#   Round 2 questions: helpers A, B and C (weight 1 each).
# Validation questions also get the tier to check against ("ref"): the real judge's for round 1, the majority of the
# three helpers for round 2 (as in the fair test). Test questions are unchanged.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/label-collect.py
import json, glob
from collections import Counter
from pathlib import Path

here = Path(__file__).resolve().parent
rows = json.load(open(here.parent / 'items-v2.json', encoding='utf8'))
by_key = {r['key']: r for r in rows}
lkey = json.load(open(here / 'label-key.json', encoding='utf8'))
DIMS = ('reasoning', 'subtasks', 'output', 'context')
W = dict(reasoning=.3, subtasks=.25, output=.2, context=.15, input=.1)
tier = lambda d: (lambda s: 0 if s < 1.8 else 1 if s < 3.0 else 2)(round(sum(W[k] * d[k] for k in W), 2))
extra = {}
for b in range(101, 147):
    for f in glob.glob(str(here / 'scores' / f'scores-{b}*.json')):
        for s in json.load(open(f, encoding='utf8'))['scores']:
            pid, tag = s['id'].rsplit('.', 1)
            extra.setdefault(lkey[pid], {})[tag] = {'scenario': s['scenario'], **{k: int(s[k]) for k in DIMS}}
missing, agree_real = 0, Counter()
for r in rows:
    if r['split'] not in ('train', 'val', 'train2', 'val2'):
        continue
    e = extra.get(r['key'], {})
    if r['split'] in ('train', 'val'):
        real = {'scenario': r['judge']['scenario'], **{k: r['judge']['dims'][k] for k in DIMS}}
        votes = [{**real, 'w': 2}] + [{**e[t], 'w': 1} for t in ('e', 'f') if t in e]
        ref = tier(r['judge']['dims'])
        for t in ('e', 'f'):
            if t in e:
                agree_real[t] += tier({**e[t], 'input': r['input']}) == ref
                agree_real['n' + t] += 1
    else:
        votes = [{**v, 'w': 1} for v in r['votes']] + ([{**e['c'], 'w': 1}] if 'c' in e else [])
        top, n = Counter(tier({**v, 'input': r['input']}) for v in votes).most_common(1)[0]
        ref = top if n >= 2 else 1
    missing += len(votes) < 3
    r['votes'], r['ref'] = votes, ref
json.dump(rows, open(here.parent / 'items-v3.json', 'w', encoding='utf8'))
print(f'{missing} training/validation questions with fewer than 3 opinions')
for t in ('e', 'f'):
    if agree_real['n' + t]:
        print(f'helper {t.upper()} vs the real judge on round 1 questions: same tier {100 * agree_real[t] / agree_real["n" + t]:.1f}% of {agree_real["n" + t]}')

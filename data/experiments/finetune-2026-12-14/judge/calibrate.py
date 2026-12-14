# How closely the Haiku helpers match the app's real judge, on the old questions hidden in the batches:
# opinion A (batches 01-24), opinion B (batches 51-74) and their average.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/calibrate.py
import json, glob, math
from pathlib import Path

here = Path(__file__).resolve().parent
key = json.load(open(here / 'calibration-key.json', encoding='utf8'))
questions = {}
for f in glob.glob(str(here / 'batches' / '*.jsonl')):
    for line in open(f, encoding='utf8'):
        it = json.loads(line)
        questions[it['id']] = it['question']
DIMS = ('reasoning', 'subtasks', 'output', 'context')


def read(batches):
    out = {}
    for b in batches:
        for f in glob.glob(str(here / 'scores' / f'scores-{b:02d}*.json')):
            for s in json.load(open(f, encoding='utf8'))['scores']:
                if s['id'] in key:
                    out[s['id']] = s
    return out


W = dict(reasoning=.3, subtasks=.25, output=.2, context=.15, input=.1)
tier = lambda d: (lambda s: 0 if s < 1.8 else 1 if s < 3.0 else 2)(round(sum(W[k] * d[k] for k in W), 2))
inp = lambda q: (lambda n: 1 if n <= 40 else 2 if n <= 200 else 3 if n <= 800 else 4 if n <= 3000 else 5)(math.ceil(len(q) / 3.6))
A, B = read(range(1, 25)), read(range(51, 75))


def report(name, ids, dims_of, scen_of):
    if not ids:
        return
    same = sum(tier(dims_of(i)) == tier(key[i]['judge']['dims']) for i in ids)
    hi = sum(tier(dims_of(i)) > tier(key[i]['judge']['dims']) for i in ids)
    lo = sum(tier(dims_of(i)) < tier(key[i]['judge']['dims']) for i in ids)
    sc = sum(scen_of(i) == key[i]['judge']['scenario'] for i in ids)
    print(f'{name:30s} {len(ids)} questions: same tier {100 * same / len(ids):.1f}% (higher {hi}, lower {lo}); same scenario {100 * sc / len(ids):.1f}%')


d = lambda s, i: {**{k: s[k] for k in DIMS}, 'input': inp(questions[i])}
report('opinion A', list(A), lambda i: d(A[i], i), lambda i: A[i]['scenario'])
report('opinion B', list(B), lambda i: d(B[i], i), lambda i: B[i]['scenario'])
both = [i for i in A if i in B]
report('average of A and B', both, lambda i: {**{k: (A[i][k] + B[i][k]) / 2 for k in DIMS}, 'input': inp(questions[i])}, lambda i: A[i]['scenario'])
report('A and B on the same questions', both, lambda i: d(B[i], i), lambda i: B[i]['scenario'])
if both:
    print(f'A and B agree with each other on the tier of {100 * sum(tier(d(A[i], i)) == tier(d(B[i], i)) for i in both) / len(both):.1f}% of these')
print('For comparison: the real judge asked twice agreed with itself on 91-93% of tiers.')

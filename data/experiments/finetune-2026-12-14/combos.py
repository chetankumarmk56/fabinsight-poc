# Scores models and averages of models, read the way the app reads them (expected reasoning, subtasks and output,
# rounded; likeliest context), on validation (to choose) and on the fair test (to report).
# --soft reads them without rounding first: expected value of every head (context too), added up, then cut at 1.8/3.0.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/combos.py name=probs.npz ... [--test] [--soft]
import json, sys, itertools
import numpy as np

here = 'data/experiments/finetune-2026-12-14/'
W = dict(reasoning=.3, subtasks=.25, output=.2, context=.15, input=.1)
tier = lambda d: (lambda s: 0 if s < 1.8 else 1 if s < 3.0 else 2)(round(sum(W[k] * d[k] for k in W), 2))
rows = {r['key']: r for r in json.load(open(here + 'items-v2.json', encoding='utf8'))}
gold = json.load(open(here + 'judge/fair-gold.json', encoding='utf8'))
args = [a for a in sys.argv[1:] if '=' in a]
show_test = '--test' in sys.argv
soft = '--soft' in sys.argv
models = {a.split('=')[0]: np.load(a.split('=')[1]) for a in args}
keys = list(next(iter(models.values()))['keys'])


def tiers(P):
    out = {}
    for i, k in enumerate(keys):
        if soft:
            e = {x: float((P[x][i] * np.arange(1, 6)).sum()) for x in ('reasoning', 'subtasks', 'output', 'context')}
            out[k] = tier({**e, 'input': rows[k]['input']})
            continue
        d = {x: min(5, max(1, round(float((P[x][i] * np.arange(1, 6)).sum())))) for x in ('reasoning', 'subtasks', 'output')}
        d['context'] = int(P['context'][i].argmax()) + 1
        d['input'] = rows[k]['input']
        out[k] = tier(d)
    return out


def ref_val(k):
    return tier({**rows[k]['judge']['dims']})


def report(name, P):
    t = tiers(P)
    pick = lambda f: [k for k in keys if f(rows[k])]
    acc = lambda ks, ref: 100 * sum(t[k] == ref(k) for k in ks) / len(ks)
    v_old, v_new = pick(lambda r: r['split'] == 'val'), pick(lambda r: r['split'] == 'val2')
    line = f'{name:34s} validation: old {acc(v_old, ref_val):.1f}%  new {acc(v_new, ref_val):.1f}%  both {acc(v_old + v_new, ref_val):.1f}%'
    if show_test:
        g = lambda k: gold[k]['gold']
        fair = [k for k in keys if k in gold and gold[k]['split'] != 'typos']
        r1 = [k for k in fair if gold[k]['split'] != 'test2']
        tricky = [k for k in r1 if gold[k]['split'] in ('meaning', 'newtricky')]
        settled = [k for k in fair if gold[k]['settled']]
        real = lambda k: tier(rows[k]['judge']['dims'])
        line += (f' | fair test: all {acc(fair, g):.1f}%  settled {acc(settled, g):.1f}%  round 1 {acc(r1, g):.1f}%  round 2 {acc([k for k in fair if k not in r1], g):.1f}%'
                 f'  tricky {acc(tricky, g):.1f}% | real judge, round 1: {acc(r1, real):.1f}%')
    print(line)


avg = lambda ms, w=None: {h: sum((w or [1] * len(ms))[i] * models[m][h] for i, m in enumerate(ms)) / sum(w or [1] * len(ms)) for h in ('scenario', 'reasoning', 'subtasks', 'output', 'context')}
for m in models:
    report(m, avg([m]))
for n in range(2, len(models) + 1):
    for ms in itertools.combinations(models, n):
        report(' + '.join(ms), avg(list(ms)))

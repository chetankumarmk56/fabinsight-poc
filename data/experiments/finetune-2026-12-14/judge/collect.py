# Gathers the Haiku helpers' scores of the new questions into judge-scores.json, which build-items.py reads.
# Every new question has two opinions from different helpers:
#   opinion A: batches 01-24 (MES questions) or 31-33 (general questions, rescored with the extra rule);
#   opinion B: batches 51-74 (the same questions again, another order, other helpers).
# Saved per question: both opinions ("votes"), the average of each score ("dims", input measured as the app does)
# and the scenario they agree on (or the first one's when they differ). The hidden old questions are left out.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/collect.py
import json, glob, math
from pathlib import Path

here = Path(__file__).resolve().parent
key = json.load(open(here / 'calibration-key.json', encoding='utf8'))
questions, writer = {}, {}
for t in json.load(open(here.parent / 'questions.json', encoding='utf8'))['threads']:
    for i, q in enumerate(t['questions']):
        questions[f"{t['id']}.{i + 1}"] = q
        writer[f"{t['id']}.{i + 1}"] = t['writer']
inp = lambda q: (lambda n: 1 if n <= 40 else 2 if n <= 200 else 3 if n <= 800 else 4 if n <= 3000 else 5)(math.ceil(len(q) / 3.6))
DIMS = ('reasoning', 'subtasks', 'output', 'context')


def read(batches):
    out = {}
    for b in batches:
        for f in glob.glob(str(here / 'scores' / f'scores-{b:02d}*.json')):
            for s in json.load(open(f, encoding='utf8'))['scores']:
                out[s['id']] = {'scenario': s['scenario'], **{k: int(s[k]) for k in DIMS}}
    return out


first, general, second = read(range(1, 25)), read(range(31, 34)), read(range(51, 75))
scores, one = {}, 0
for qid, q in questions.items():
    a = general.get(qid) if writer[qid] == 'O' else first.get(qid)
    votes = [v for v in (a, second.get(qid)) if v]
    if not votes:
        continue
    one += len(votes) == 1
    scores[qid] = {'scenario': votes[0]['scenario'], 'reason': '', 'votes': votes,
                   'dims': {k: sum(v[k] for v in votes) / len(votes) for k in DIMS} | {'input': inp(q)}}
missing = [i for i in questions if i not in scores]
json.dump({'model': 'claude-haiku (Claude Code helpers, judge instructions + 47 examples), two opinions per question', 'cost': 0, 'scores': scores},
          open(here.parent / 'judge-scores.json', 'w', encoding='utf8'))
agree = sum(1 for s in scores.values() if len(s['votes']) == 2 and s['votes'][0] == s['votes'][1])
print(f'{len(scores)} of {len(questions)} new questions scored ({one} with one opinion only); both opinions identical on {agree}' + (f'; missing e.g. {missing[:5]}' if missing else ''))

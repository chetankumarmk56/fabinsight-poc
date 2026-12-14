# Round 2: one file with every judged question and its split, for training and testing.
#   old practice questions -> 'train' or 'val' exactly as in round 1 (so validation stays comparable);
#   old tests keep their names (fresh, holdout, newtest, meaning, newtricky, typos);
#   new questions -> 'train2', 'val2' or 'test2' from merge.ts.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/build-items.py
import json, math, random
from pathlib import Path

here = Path(__file__).resolve().parent
old = json.load(open(here.parent / 'finetune-2026-12-09' / 'items-all.json', encoding='utf8'))
practice = [r for r in old if r['split'] == 'practice']
threads = sorted({r['id'].rsplit('.', 1)[0] for r in practice if r['id'].startswith('g')})
random.Random(1).shuffle(threads)
val_threads = set(threads[: len(threads) // 5])
rows = []
for r in old:
    r = dict(r)
    if r['split'] == 'practice':
        r['split'] = 'val' if r['id'].rsplit('.', 1)[0] in val_threads else 'train'
    r['input'] = r['judge']['dims']['input']
    rows.append(r)

q = json.load(open(here / 'questions.json', encoding='utf8'))['threads']
scores = json.load(open(here / 'judge-scores.json', encoding='utf8'))['scores']
tokens = lambda s: math.ceil(len(s) / 3.6)
input_score = lambda n: 1 if n <= 40 else 2 if n <= 200 else 3 if n <= 800 else 4 if n <= 3000 else 5
missing = 0
for t in q:
    for i, question in enumerate(t['questions']):
        key = f"{t['id']}.{i + 1}"
        j = scores.get(key)
        if not j or j.get('failed'):
            missing += 1
            continue
        earlier = t['questions'][max(0, i - 3):i]
        rows.append({'key': key + '|', 'id': key, 'split': t['set'] + '2', 'typos': False, 'kind': t['kind'], 'writer': t['writer'],
                     'question': question, 'earlier': earlier, 'text': f'{earlier[-1]} | {question}' if earlier else question,
                     'judge': {'scenario': j['scenario'], 'dims': j['dims']}, 'votes': j.get('votes'), 'input': input_score(tokens(question))})
json.dump(rows, open(here / 'items-v2.json', 'w', encoding='utf8'))
count = {}
for r in rows:
    count[r['split']] = count.get(r['split'], 0) + 1
print(len(rows), 'rows', json.dumps(count), f'({missing} new questions without a judge score)')

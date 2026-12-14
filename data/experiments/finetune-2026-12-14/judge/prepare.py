# Splits the new questions into batches for Haiku helpers to score, like the app's judge. Each batch also holds about
# 18 old questions the real judge (Haiku through the API) already scored, mixed in at random places and given neutral
# ids, so we can measure how closely the helpers match the real judge.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/prepare.py [batches=24]
import json, random, sys
from pathlib import Path

here = Path(__file__).resolve().parent
root = here.parent
n_batches = int(sys.argv[1]) if len(sys.argv) > 1 else 24
items = []
for t in json.load(open(root / 'questions.json', encoding='utf8'))['threads']:
    for i, q in enumerate(t['questions']):
        items.append({'id': f"{t['id']}.{i + 1}", 'earlier': t['questions'][max(0, i - 3):i], 'question': q})

rng0 = random.Random(7)
rng0.shuffle(items)  # mix writers and kinds across batches
old = json.load(open(root.parent / 'finetune-2026-12-09' / 'items-all.json', encoding='utf8'))
anchors = set(json.load(open(here / 'anchor-keys.json')))
pool = [r for r in old if not r['typos'] and r['key'] not in anchors]
rng = random.Random(14)
rng.shuffle(pool)
calib = pool[: 18 * n_batches]
key = {}
cal_items = []
for k, r in enumerate(calib):
    cid = f'nZ{k + 1:04d}.1'  # looks like any other id
    key[cid] = {'key': r['key'], 'split': r['split'], 'judge': r['judge']}
    cal_items.append({'id': cid, 'earlier': r['earlier'], 'question': r['question']})
json.dump(key, open(here / 'calibration-key.json', 'w', encoding='utf8'))

(here / 'batches').mkdir(exist_ok=True)
(here / 'scores').mkdir(exist_ok=True)
size = -(-len(items) // n_batches)
for b in range(n_batches):
    batch = items[b * size:(b + 1) * size] + cal_items[b * 18:(b + 1) * 18]
    rng.shuffle(batch)
    with open(here / 'batches' / f'batch-{b + 1:02d}.jsonl', 'w', encoding='utf8') as f:
        for it in batch:
            f.write(json.dumps(it, ensure_ascii=False) + '\n')
print(f'{len(items)} new + {len(cal_items)} calibration questions in {n_batches} batches of about {size + 18}')

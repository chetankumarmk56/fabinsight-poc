# The fair test: every test question with three opinions, the majority being the right answer.
#   Round 1 test questions (333): the real judge's saved score + two more helper opinions (batches 81-84 and 85-86).
#   Round 2 test questions (523): the two helper opinions they have + one more (batches 81-84).
# Typo copies of round 1 questions take their original's answer. Ids are neutral, so helpers can't tell old from new.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/fair-prepare.py
import json, random
from pathlib import Path

here = Path(__file__).resolve().parent
rows = json.load(open(here.parent / 'items-v2.json', encoding='utf8'))
tests = [r for r in rows if r['split'] not in ('train', 'train2', 'val', 'val2', 'typos')]
rng = random.Random(81)
rng.shuffle(tests)
key, c_items, d_items = {}, [], []
for k, r in enumerate(tests):
    fid = f'f{k + 1:04d}'
    key[fid] = r['key']
    c_items.append({'id': f'{fid}.c', 'earlier': r['earlier'], 'question': r['question']})
    if r['split'] != 'test2':
        d_items.append({'id': f'{fid}.d', 'earlier': r['earlier'], 'question': r['question']})
json.dump(key, open(here / 'fair-key.json', 'w', encoding='utf8'))


def write(items, first, n):
    size = -(-len(items) // n)
    for b in range(n):
        with open(here / 'batches' / f'batch-{first + b}.jsonl', 'w', encoding='utf8') as f:
            for it in items[b * size:(b + 1) * size]:
                f.write(json.dumps(it, ensure_ascii=False) + '\n')


write(c_items, 81, 4)
rng.shuffle(d_items)
write(d_items, 85, 2)
print(f'{len(tests)} test questions: {len(c_items)} in batches 81-84, {len(d_items)} round 1 questions again in batches 85-86')

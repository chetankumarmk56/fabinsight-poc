# More opinions for every training and validation question, so the model learns settled answers:
#   round 1 questions (3,031, scored once by the real judge): two helper opinions, E and F;
#   round 2 questions (4,623, scored twice by helpers): a third helper opinion, C.
# Batches 101 upwards, about 230 questions each, mixed; E and F of one question are never in the same batch.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/judge/label-prepare.py
import json, random
from pathlib import Path

here = Path(__file__).resolve().parent
rows = [r for r in json.load(open(here.parent / 'items-v2.json', encoding='utf8')) if r['split'] in ('train', 'val', 'train2', 'val2')]
rng = random.Random(101)
key, first, second = {}, [], []
for k, r in enumerate(rows):
    pid = f'p{k + 1:05d}'
    key[pid] = r['key']
    item = lambda tag: {'id': f'{pid}.{tag}', 'earlier': r['earlier'], 'question': r['question']}
    if r['split'] in ('train', 'val'):
        first.append(item('e'))
        second.append(item('f'))
    else:
        first.append(item('c'))
json.dump(key, open(here / 'label-key.json', 'w', encoding='utf8'))
rng.shuffle(first)
rng.shuffle(second)
n_first, n_second = round(len(first) / 230), round(len(second) / 230)


def write(items, start, n):
    size = -(-len(items) // n)
    for b in range(n):
        with open(here / 'batches' / f'batch-{start + b}.jsonl', 'w', encoding='utf8') as f:
            for it in items[b * size:(b + 1) * size]:
                f.write(json.dumps(it, ensure_ascii=False) + '\n')


write(first, 101, n_first)
write(second, 101 + n_first, n_second)
print(f'{len(first) + len(second)} scorings in batches 101-{100 + n_first + n_second} ({n_first} + {n_second})')

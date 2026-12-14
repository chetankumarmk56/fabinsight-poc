# Shows a random sample of the questions written before (all sets), so writers can avoid repeating them.
# Usage (from the project folder): python -I data/experiments/finetune-2026-12-14/sample-old.py <kind or word> [how many]
import json, random, sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')
here = Path(__file__).resolve().parent
items = json.load(open(here.parent / 'finetune-2026-12-09' / 'items-all.json', encoding='utf8'))
seen, rows = set(), []
for r in items:
    if r['typos'] or r['question'] in seen:
        continue
    seen.add(r['question'])
    rows.append(r)
what = (sys.argv[1] if len(sys.argv) > 1 else '').lower()
n = int(sys.argv[2]) if len(sys.argv) > 2 else 50
pick = [r for r in rows if r['kind'] == what or r['judge']['scenario'] == what] or [r for r in rows if what in r['question'].lower()]
random.shuffle(pick)
print(f'{len(pick)} old questions match "{what}"; {min(n, len(pick))} at random:')
for r in pick[:n]:
    print('-', r['question'])

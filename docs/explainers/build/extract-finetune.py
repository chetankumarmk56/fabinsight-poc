# Real numbers for the "How fine-tuning works" explainer:
#  1. A short real training run (60 steps of 16 questions) from the original bge-base with new, random heads,
#     using the app model's own training data and settings (finetune-v7.py), recording what changes at every step.
#  2. Meaning maps of the same 700 test questions before (original bge-base) and after fine-tuning (the app model).
#  3. Facts about the full run that made the app model (its log, train-base-v9s1.log) and its export.
# Writes docs/explainers/fine-tuning/data.json.
# Usage (from the project folder): python docs/explainers/build/extract-finetune.py
import json, math, random, re, sys
from collections import Counter
from pathlib import Path
import numpy as np
import torch
from torch import nn
from sentence_transformers import SentenceTransformer

sys.path.insert(0, str(Path(__file__).resolve().parent))
from app_model import APP, BASE, H, P, W, app_vector, score_of, text_of, tier_name, tier_no

sys.stdout.reconfigure(encoding='utf-8')
torch.set_num_threads(6); torch.manual_seed(0); random.seed(0); np.random.seed(0)
OUT = P / 'docs/explainers/fine-tuning/data.json'
r2, r5 = P / 'data/experiments/finetune-2026-12-14', P / 'data/experiments/finetune-r5'
SCEN = ['greeting', 'lookup', 'analysis', 'root_cause', 'export', 'dashboard', 'deck']
DIMS = ('reasoning', 'subtasks', 'output', 'context')
SIZE = {'scenario': 7, **{k: 5 for k in DIMS}, 'tier': 3}
r = lambda x, n=4: float(round(float(x), n))
SCALE = 10.0
data = {'scenarios': SCEN}

# ---- 1. A short real training run -------------------------------------------------------------------------
items = json.load(open(r2 / 'items-v2.json', encoding='utf8'))
for f in ('items-r5', 'items-r7', 'items-r8', 'items-r9'):
    items += json.load(open(r5 / f'{f}.json', encoding='utf8'))
real = json.load(open(r2 / 'judge/real-scores.json', encoding='utf8'))['runs']
ROUND1 = {'train', 'val', 'fresh', 'newtest', 'holdout', 'meaning', 'newtricky', 'typos'}
for x in items:
    x['text'] = text_of(x['question'], x['earlier'])
    x['runs'] = ([x['judge']] if x['split'] in ROUND1 else []) + real.get(x['id'], [])
of = lambda *names: [x for x in items if x['split'] in names and x['runs']]
train, val = of('train', 'train2', 'train5', 'train7', 'train8', 'train9'), of('val', 'val2', 'val5', 'val7', 'val8', 'val9')
test = of('fresh', 'newtest', 'holdout', 'meaning', 'newtricky', 'typos', 'test2', 'test5', 'test7')
for x in train:  # each judge answer counts for its share
    x['target'] = {k: [0.0] * n for k, n in SIZE.items()}
    for v in x['runs']:
        for k in SIZE:
            j = SCEN.index(v['scenario']) if k == 'scenario' else tier_no({**v['dims'], 'input': x['input']}, v['scenario']) if k == 'tier' else int(v['dims'][k]) - 1
            x['target'][k][j] += 1 / len(x['runs'])
random.shuffle(train)
model = SentenceTransformer(str(BASE), device='cpu', local_files_only=True).float()
model.max_seq_length = 256
frozen = 0
for n_, p in model.named_parameters():
    if 'word_embeddings' in n_:
        p.requires_grad = False
        frozen += p.numel()
total_params = sum(p.numel() for p in model.parameters())
pooler = sum(p.numel() for n_, p in model.named_parameters() if 'pooler' in n_)  # in BAAI's file, but never used
dim = model.get_sentence_embedding_dimension()
heads = nn.ModuleDict({k: nn.Linear(dim, n) for k, n in SIZE.items()})
head_params = sum(p.numel() for p in heads.parameters())
drop = nn.Dropout(0.1)


def encode(texts):
    feats = model.preprocess(texts) if hasattr(model, 'preprocess') else model.tokenize(texts)
    return model(feats)['sentence_embedding']


@torch.no_grad()
def look(text, earlier_q=None):
    model.eval(); heads.eval()
    e = encode([text]) * SCALE
    out = {k: [r(x) for x in torch.softmax(h(e), -1)[0]] for k, h in heads.items()}
    exp = {k: r(sum(p * (i + 1) for i, p in enumerate(out[k])), 3) for k in ('reasoning', 'subtasks', 'output')}
    dims = {k: min(5, max(1, round(exp[k]))) for k in exp}
    dims['context'] = int(np.argmax(out['context'])) + 1
    dims['input'] = 1
    model.train(); heads.train()
    kind = SCEN[int(np.argmax(out['scenario']))]
    return {'p': out, 'expected': exp, 'dims': dims, 'score': score_of(dims), 'tier': tier_name(dims, kind), 'scenario': kind}


ETC_ID = model.tokenizer.convert_tokens_to_ids('etc')  # a row of the word table (frozen), to show it never moves
MAIN = 'Which etch tools had the most unscheduled downtime this week, and why?'
BS, STEPS, LR = 16, 60, 3e-5
batches = [train[i * BS:(i + 1) * BS] for i in range(STEPS)]
TRACKED = 7
tracked = batches[0][TRACKED]  # one question from the first batch, to watch it learn its own answer
params = [{'params': [p for p in model.parameters() if p.requires_grad], 'lr': LR}, {'params': heads.parameters(), 'lr': 1e-3}]
opt = torch.optim.AdamW(params, weight_decay=0.01)
warm = int(0.1 * STEPS)
sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, s / max(1, warm)) * max(0.0, (STEPS - s) / max(1, STEPS - warm)))
ce = nn.CrossEntropyLoss(reduction='none')
SNAP = [0, 1, 2, 3, 5, 8, 12, 20, 30, 45, 60]
watch_w = lambda: {'head': r(heads['reasoning'].weight[3, 0], 5),
                   'layer12': r(model[0].auto_model.encoder.layer[11].attention.self.query.weight[0, 0], 6),
                   'word': r(model[0].auto_model.embeddings.word_embeddings.weight[ETC_ID, 0], 6)}
demo = {'tracked_index': TRACKED, 'steps': STEPS, 'batch': BS, 'lr': LR, 'snapshots': [], 'loss': [], 'loss_by_head': [], 'lr_model': [], 'lr_heads': [],
        'grad_norm': [], 'weights': [watch_w()], 'tracked': {'text': tracked['text'], 'target': {k: [r(x, 3) for x in v] for k, v in tracked['target'].items()}},
        'main': MAIN}
demo['snapshots'].append({'step': 0, 'main': look(MAIN), 'tracked': look(tracked['text'])})
for step, chunk in enumerate(batches, 1):
    e = drop(encode([x['text'] for x in chunk])) * SCALE
    per_q = torch.zeros(len(chunk)); by_head = {}
    for k, h in heads.items():
        y = torch.tensor([x['target'][k] for x in chunk])
        l = ce(h(e), y)
        per_q += l.detach(); by_head[k] = r(l.mean(), 4)
        if k == 'scenario':
            loss = l.mean()
        else:
            loss = loss + l.mean()
    if step == 1:  # the first batch in full: questions, targets, what the untrained model said, the loss
        with torch.no_grad():
            pr = {k: torch.softmax(h(e), -1) for k, h in heads.items()}
        demo['batch1'] = [{'text': x['text'][:110], 'scenario': SCEN[int(np.argmax(x['target']['scenario']))],
                           'target': {k: int(np.argmax(x['target'][k])) + 1 for k in DIMS},
                           'p_scenario': r(pr['scenario'][i][SCEN.index(SCEN[int(np.argmax(x['target']['scenario']))])], 3),
                           'p_reasoning': [r(v, 3) for v in pr['reasoning'][i]], 'loss': r(per_q[i], 3)} for i, x in enumerate(chunk)]
        # Cross-entropy worked through for the tracked question, every head.
        i = chunk.index(tracked)
        demo['ce'] = {k: {'target': [r(v, 3) for v in tracked['target'][k]], 'p': [r(v, 4) for v in pr[k][i]],
                          'terms': [r(-t * math.log(max(float(p), 1e-12)), 4) for t, p in zip(tracked['target'][k], pr[k][i])]} for k in pr}
    opt.zero_grad(); loss.backward()
    if step == 1:  # how big the push is on each part of the model
        g = lambda ps: float(torch.sqrt(sum((p.grad ** 2).sum() for p in ps if p.grad is not None)))
        enc = model[0].auto_model
        demo['grad_parts'] = [{'part': 'heads', 'norm': r(g(list(heads.parameters())), 4)}] + \
            [{'part': f'layer {L + 1}', 'norm': r(g(list(enc.encoder.layer[L].parameters())), 4)} for L in range(11, -1, -1)] + \
            [{'part': 'positions', 'norm': r(g([enc.embeddings.position_embeddings.weight]), 4)},
             {'part': 'word table (frozen)', 'norm': 0.0}]
    gn = torch.nn.utils.clip_grad_norm_([p for gp in params for p in gp['params']], 1.0)
    demo['lr_model'].append(r(opt.param_groups[0]['lr'], 8)); demo['lr_heads'].append(r(opt.param_groups[1]['lr'], 6))
    opt.step(); sched.step()
    demo['loss'].append(r(loss, 4)); demo['loss_by_head'].append(by_head); demo['grad_norm'].append(r(gn, 3))
    demo['weights'].append(watch_w())
    if step in SNAP:
        demo['snapshots'].append({'step': step, 'main': look(MAIN), 'tracked': look(tracked['text'])})
    print(f'step {step}: loss {float(loss):.3f}', flush=True)
demo['params'] = {'total': total_params, 'frozen_word_table': frozen, 'trained': total_params - frozen - pooler, 'heads': head_params}
data['demo'] = demo

# ---- 2. Meaning maps before and after -----------------------------------------------------------------------
pick = []
for row in test:
    if row.get('typos') or len(row['runs']) < 3:
        continue
    tiers = [tier_name(x['dims'], x['scenario']) for x in row['runs'][:3]]
    pick.append((row, Counter(tiers).most_common(1)[0][0]))
rng = np.random.default_rng(7)
pick = [pick[i] for i in rng.choice(len(pick), size=700, replace=False)]
texts = [row['text'] for row, _ in pick]
labels = [t for _, t in pick]
base = SentenceTransformer(str(BASE), device='cpu', local_files_only=True)
vb = base.encode(texts, batch_size=64, normalize_embeddings=True)
va = np.array([app_vector(t) for t in texts])


def flat(v):
    mu = v.mean(0); _, _, Vt = np.linalg.svd(v - mu, full_matrices=False)
    return (v - mu) @ Vt[:2].T


def knn(v, k=10):  # how often a question's 10 nearest neighbours mostly share its tier
    s = v @ v.T; np.fill_diagonal(s, -9)
    ok = 0
    for i in range(len(v)):
        nb = np.argsort(-s[i])[:k]
        ok += Counter(labels[j] for j in nb).most_common(1)[0][0] == labels[i]
    return r(ok / len(v), 3)


fb, fa = flat(vb), flat(va)
data['maps'] = {'before': [[r(a, 4), r(b, 4)] for a, b in fb], 'after': [[r(a, 4), r(b, 4)] for a, b in fa], 'tier': labels,
                'q': [row['question'][:80] for row, _ in pick], 'knn_before': knn(vb), 'knn_after': knn(va)}

# ---- 3. The full run behind the app model ---------------------------------------------------------------------
log = (r5 / 'train-base-v9s1.log').read_text(encoding='utf8')
ep = [{'epoch': int(m[0]), 'loss': float(m[1]), 'val': float(m[2]), 'minutes': float(m[3])}
      for m in re.findall(r'epoch (\d+): train loss ([\d.]+), validation same tier: formula ([\d.]+)%.*\(([\d.]+) min\)', log)]
assert len(ep) == 5 and f'train {len(train)}, validation {len(val)}' in log
data['run'] = {'epochs': ep, 'questions': len(train), 'validation': len(val), 'test': sum(len(x['runs']) >= 3 and x['split'] != 'typos' for x in test),
               'batches_per_epoch': math.ceil(len(train) / 16), 'best': max(ep, key=lambda x: x['val'])}
data['export'] = {'fp32_mb': 435, 'int8_mb': r(sum(f.stat().st_size for f in APP.glob('model.onnx*')) / 1e6, 1)}


def app_look(q):  # the finished model on one question, read as the app reads it
    v = app_vector(q)
    p = {}
    for k, h in H['heads'].items():
        z = np.array(h['weight']) @ v + np.array(h['bias']); e = np.exp(z - z.max()); p[k] = [r(x) for x in e / e.sum()]
    exp = {k: r(sum(x * (i + 1) for i, x in enumerate(p[k])), 3) for k in ('reasoning', 'subtasks', 'output')}
    dims = {**{k: min(5, max(1, round(x))) for k, x in exp.items()}, 'context': int(np.argmax(p['context'])) + 1, 'input': 1}
    kind = SCEN[int(np.argmax(p['scenario']))]
    return {'p': p, 'dims': dims, 'scenario': kind, 'sure': max(p['scenario']), 'score': score_of(dims), 'tier': tier_name(dims, kind), 'expected': exp}


data['after_main'] = app_look(MAIN)
data['after_tracked'] = app_look(tracked['text'])
# A short question the judge scored twice and differently on one score: its target is shared between the two answers.
for x in train:
    if len(x['runs']) == 2 and not x['earlier'] and len(x['question']) < 80 and x['runs'][0]['scenario'] == x['runs'][1]['scenario']:
        differ = [k for k in DIMS if x['runs'][0]['dims'][k] != x['runs'][1]['dims'][k]]
        if differ == ['reasoning']:
            data['split_example'] = {'q': x['question'], 'answers': [v['dims']['reasoning'] for v in x['runs']], 'target': x['target']['reasoning']}
            break
# The same held-out tests for the model of each round, all under today's tier rule (eval-r8.py, 'rounded').
data['rounds'] = [['Round 4, bge-small', 6595, 75.1, 65.9], ['Round 5, bge-small', 15428, 88.6, 76.7], ['Round 8, bge-small', 19295, 89.0, 79.8], ['Round 9, bge-base (in the app)', 22195, 90.2, 82.6]]
OUT.parent.mkdir(parents=True, exist_ok=True)
json.dump(data, open(OUT, 'w', encoding='utf8'), separators=(',', ':'))
print('wrote', OUT, f'{OUT.stat().st_size / 1024:.0f} KB; knn before {data["maps"]["knn_before"]} after {data["maps"]["knn_after"]}')

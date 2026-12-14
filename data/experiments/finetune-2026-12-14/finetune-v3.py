# Round 3 (14 Dec 2026): as round 2, but every question has three opinions as weighted votes (items-v3.json,
# judge/label-collect.py), validation is checked against each question's 'ref' tier, and an optional teacher's
# predictions (a .npz from teach.py) can be mixed into the targets: python -I finetune-v3.py ... [teacher.npz weight]
# Round 2 notes: the round-1 script (finetune-2026-12-09/finetune-ctx.py) trained on the old and new
# questions together. Splits come from items-v2.json (build-items.py): train + train2 to learn from, val + val2 to
# pick the best epoch; tests are never trained on or used to choose anything.
# Round 1 notes, Stage 2: fine-tunes an embedding model (the whole model, not just a classifier on top) to give the
# judge's answers: the scenario and the reasoning, subtasks and output scores (1-5). Context and input come from
# the word rules, as before.
# Practice questions are split by chat thread: 80% to train on, 20% to choose the best epoch and (in pred-eval)
# how to combine with the rules. Test questions are never trained on or used to choose anything.
# Stage 4 variant: context (how much a question leans on earlier ones) is a fifth head, so the word rules aren't needed.
# Context is read as its likeliest score, not an average: the judge nearly always gives 1 or 5.
# Usage: python -I finetune-ctx.py <items.json> <model dir> <out name> <prefix|-> <lr> <epochs> <save dir|->
import copy, json, math, random, sys, time
import numpy as np
import torch
from torch import nn
from sentence_transformers import SentenceTransformer

items_file, model_dir, name, prefix, lr, epochs, save_dir = sys.argv[1:8]
TEACH, TEACH_AT, TEACH_W = None, {}, 0.0
if len(sys.argv) > 9:
    TEACH = np.load(sys.argv[8]); TEACH_W = float(sys.argv[9]); TEACH_AT = {k: i for i, k in enumerate(TEACH['keys'])}
prefix = '' if prefix == '-' else prefix
lr, epochs = float(lr), int(epochs)
torch.manual_seed(0); random.seed(0); np.random.seed(0)
torch.set_num_threads(4)

SCEN = ['greeting', 'lookup', 'analysis', 'root_cause', 'export', 'dashboard', 'deck']
DIMS = ('reasoning', 'subtasks', 'output', 'context')
items = json.load(open(items_file, encoding='utf8'))
train = [r for r in items if r['split'] in ('train', 'train2')]
val = [r for r in items if r['split'] in ('val', 'val2')]
tests = [r for r in items if r['split'] not in ('train', 'train2', 'val', 'val2')]
print(f'{name}: train {len(train)}, validation {len(val)}, test {len(tests)}', flush=True)

model = SentenceTransformer(model_dir, device='cpu', local_files_only=True).float()
model.max_seq_length = 128
# The word-embedding table is most of EmbeddingGemma's size; freezing it saves memory and time and rarely costs accuracy.
for n_, p in model.named_parameters():
    if 'embed_tokens' in n_ or 'word_embeddings' in n_:
        p.requires_grad = False
dim = model.get_sentence_embedding_dimension()
heads = nn.ModuleDict({'scenario': nn.Linear(dim, len(SCEN)), **{k: nn.Linear(dim, 5) for k in DIMS}})
drop = nn.Dropout(0.1)
SCALE = 10.0  # the models give unit-length vectors; scaling lets the small heads make confident answers sooner

def encode(texts):
    feats = model.preprocess([prefix + t for t in texts]) if hasattr(model, 'preprocess') else model.tokenize([prefix + t for t in texts])
    return model(feats)['sentence_embedding']

def targets(rows):
    # Chances per answer for each head. One judge: all on its answer. Two helper opinions (round 2): half on each,
    # so a split decision teaches the model it is a close call.
    out = {}
    for k in ('scenario',) + DIMS:
        n = len(SCEN) if k == 'scenario' else 5
        t = torch.zeros(len(rows), n)
        for i, r in enumerate(rows):
            votes = r.get('votes') or [{'scenario': r['judge']['scenario'], **r['judge']['dims']}]
            total = sum(v.get('w', 1) for v in votes)
            for v in votes:
                t[i, SCEN.index(v['scenario']) if k == 'scenario' else int(v[k]) - 1] += v.get('w', 1) / total
            if TEACH is not None and r['key'] in TEACH_AT:
                t[i] = (1 - TEACH_W) * t[i] + TEACH_W * torch.tensor(TEACH[k][TEACH_AT[r['key']]], dtype=torch.float32)
        out[k] = t
    return out

def tier(d):
    s = 0.3 * d['reasoning'] + 0.25 * d['subtasks'] + 0.2 * d['output'] + 0.15 * d['context'] + 0.1 * d['input']
    return 0 if s < 1.8 else 1 if s < 3.0 else 2

@torch.no_grad()
def predict(rows, bs=64):
    model.eval(); out = {}
    for i in range(0, len(rows), bs):
        chunk = rows[i:i + bs]
        e = encode([r['text'] for r in chunk]) * SCALE
        pr = {k: torch.softmax(h(e), -1) for k, h in heads.items()}
        for j, r in enumerate(chunk):
            sp = pr['scenario'][j]
            row = {'scenario': SCEN[int(sp.argmax())], 'top': float(sp.max())}
            for k in DIMS:
                row[k] = float(pr[k][j].argmax() + 1) if k == 'context' else float((pr[k][j] * torch.arange(1, 6)).sum())
            out[r['key']] = row
    return out

def tier_agreement(rows, preds):
    ok = 0
    for r in rows:
        p = preds[r['key']]
        d = {'input': r['input'], **{k: min(5, max(1, round(p[k]))) for k in DIMS}}
        ok += tier(d) == (r['ref'] if 'ref' in r else tier(r['judge']['dims']))
    return ok / len(rows)

params = [{'params': [p for p in model.parameters() if p.requires_grad], 'lr': lr}, {'params': heads.parameters(), 'lr': 1e-3}]
opt = torch.optim.AdamW(params, weight_decay=0.01)
bs = 16
steps = epochs * math.ceil(len(train) / bs)
sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, s / max(1, int(0.1 * steps))) * max(0.0, (steps - s) / max(1, steps - int(0.1 * steps))))
ce = nn.CrossEntropyLoss()
best, best_state, best_epoch = -1.0, None, 0
t0 = time.time()
for ep in range(1, epochs + 1):
    model.train(); heads.train(); random.shuffle(train); total = 0.0
    for i in range(0, len(train), bs):
        chunk = train[i:i + bs]
        e = drop(encode([r['text'] for r in chunk])) * SCALE
        y = targets(chunk)
        loss = sum(ce(h(e), y[k]) for k, h in heads.items())
        opt.zero_grad(); loss.backward()
        torch.nn.utils.clip_grad_norm_([p for g in params for p in g['params']], 1.0)
        opt.step(); sched.step(); total += float(loss) * len(chunk)
    heads.eval()
    vp = predict(val)
    acc = tier_agreement(val, vp)
    old_v = tier_agreement([r for r in val if r['split'] == 'val'], vp); new_v = tier_agreement([r for r in val if r['split'] == 'val2'], vp)
    print(f'  epoch {ep}: train loss {total / len(train):.3f}, validation same tier {100 * acc:.1f}% (old {100 * old_v:.1f}%, new {100 * new_v:.1f}%)  ({(time.time() - t0) / 60:.1f} min)', flush=True)
    if acc > best:
        best, best_epoch = acc, ep
        best_state = (copy.deepcopy(model.state_dict()), copy.deepcopy(heads.state_dict()))
model.load_state_dict(best_state[0]); heads.load_state_dict(best_state[1])
heads.eval()
preds = predict(val)
preds.update(predict(tests))
json.dump({'preds': preds, 'best_epoch': best_epoch, 'val_tier': best}, open(f'ft-{name}.json', 'w', encoding='utf8'))
print(f'{name}: best epoch {best_epoch}, validation same tier {100 * best:.1f}%, total {(time.time() - t0) / 60:.1f} min', flush=True)
if save_dir != '-':
    model.save(save_dir)
    torch.save(heads.state_dict(), f'{save_dir}/heads.pt')
    json.dump({'scenarios': SCEN, 'dims': list(DIMS), 'prefix': prefix, 'heads': {k: {'weight': (h.weight * SCALE).tolist(), 'bias': h.bias.tolist()} for k, h in heads.items()}}, open(f'{save_dir}/heads.json', 'w'))
    print('saved to', save_dir)

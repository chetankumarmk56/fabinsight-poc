# Pulls real numbers out of the fine-tuned bge-base the app runs, for the "How Auto picks a model" explainer:
# tokenizing, the word table, positions, attention inside the 12 layers, the final 768 numbers, the five heads,
# the score, plus a meaning map of test questions. Writes docs/explainers/auto-model-selection/data.json.
# Usage (from the project folder): python docs/explainers/build/extract-selection.py, then node docs/explainers/build/budgets.ts
import json, math, sys
from collections import Counter
from pathlib import Path
import numpy as np
import torch
from transformers import AutoTokenizer

sys.path.insert(0, str(Path(__file__).resolve().parent))
from app_model import BASE, H, P, W, app_bert, app_vector, score_of, text_of, tier_name, tok

sys.stdout.reconfigure(encoding='utf-8')
torch.set_num_threads(4)
OUT = P / 'docs/explainers/auto-model-selection/data.json'
r = lambda x, n=4: float(round(float(x), n))
inp_score = lambda n: 1 if n <= 40 else 2 if n <= 200 else 3 if n <= 800 else 4 if n <= 3000 else 5
hf_tok = AutoTokenizer.from_pretrained(str(BASE), local_files_only=True)  # same word list as the app's tokenizer
bert = app_bert()


def read_heads(v, question):
    out = {}
    for k, h in H['heads'].items():
        Wm, b = np.array(h['weight']), np.array(h['bias'])
        z = Wm @ v + b
        e = np.exp(z - z.max())
        p = e / e.sum()
        out[k] = {'logits': [r(x, 3) for x in z], 'exp': [r(x, 5) for x in e], 'sumexp': r(e.sum(), 5), 'p': [r(x, 4) for x in p]}
    labels = H['scenarios']
    sc = out['scenario']['p']
    dims, expected = {}, {}
    for k in ('reasoning', 'subtasks', 'output'):
        expected[k] = r(sum(p * (i + 1) for i, p in enumerate(out[k]['p'])), 3)
        dims[k] = min(5, max(1, round(expected[k])))
    dims['context'] = int(np.argmax(out['context']['p'])) + 1
    chars = len(question)
    tokens = math.ceil(chars / 3.6)
    dims['input'] = inp_score(tokens)
    score, kind = score_of(dims), labels[int(np.argmax(sc))]
    return {'heads': out, 'scenario': kind, 'sure': r(max(sc), 4), 'expected': expected, 'dims': dims,
            'chars': chars, 'tokens_est': tokens, 'score': score, 'tier': tier_name(dims, kind)}


examples = [
    ('Which etch tools had the most unscheduled downtime this week, and why?', []),
    ('How many lots are on hold right now?', []),
    ('and for ETCH?', ['How many lots are on hold right now?']),
    ('Export open holds and all WIP lots to Excel', []),
    ("Build me a slide deck on last week's yield with the top 5 defect causes", []),
    ('write a SQL query to count lots on hold by reason', []),
]
data = {'model': 'bge-base-en-v1.5, fine-tuned (round 9, 15 December 2026)', 'scenarios': H['scenarios'], 'examples': []}
for q, e in examples:
    t = text_of(q, e)
    v = app_vector(t)
    enc = tok.encode(t)
    item = {'question': q, 'earlier': e, 'text': t, 'pieces': enc.tokens, 'ids': enc.ids, **read_heads(v, q)}
    data['examples'].append(item)

# ---- The main example in full detail -----------------------------------------------------------------------
main = data['examples'][0]
t = main['text']
norm = hf_tok.backend_tokenizer.normalizer.normalize_str(t)
pre = [w for w, _ in hf_tok.backend_tokenizer.pre_tokenizer.pre_tokenize_str(norm)]
main['normalized'], main['words'] = norm, pre
# Word pieces per word.
pieces_per_word = []
for w in pre:
    pieces_per_word.append({'word': w, 'pieces': hf_tok.tokenize(w)})
main['pieces_per_word'] = pieces_per_word
vocab = hf_tok.get_vocab()
main['vocab_size'] = len(vocab)
# A few neighbours in the word list, to show it's a fixed list of pieces.
inv = {i: s for s, i in vocab.items()}
main['vocab_sample'] = [[i, inv[i]] for i in [101, 102, 1996, 2129, 2156, 3398, 4185, 7592, 11865, 16018, 27321, 30521]]

ids = torch.tensor([main['ids']])
with torch.no_grad():
    emb = bert.embeddings
    word = emb.word_embeddings(ids)[0]
    pos = emb.position_embeddings(torch.arange(ids.shape[1]).unsqueeze(0))[0]
    typ = emb.token_type_embeddings(torch.zeros_like(ids))[0]
    summed = word + pos + typ
    normed = emb.LayerNorm(summed)
    assert main['ids'] == hf_tok(t)['input_ids']
    out = bert(ids, attention_mask=torch.ones_like(ids), output_attentions=True, output_hidden_states=True)
K = 10  # numbers shown per vector
main['embed'] = {'word': [[r(x, 3) for x in row[:K]] for row in word], 'pos': [[r(x, 3) for x in row[:K]] for row in pos],
                 'type': [r(x, 3) for x in typ[0][:K]], 'sum': [[r(x, 3) for x in row[:K]] for row in summed],
                 'normed': [[r(x, 3) for x in row[:K]] for row in normed]}
# Attention: every layer, every head (rounded), for the main example.
att = [[[[r(x, 3) for x in row] for row in out.attentions[L][0][h]] for h in range(12)] for L in range(12)]
main['attention'] = att
# What [CLS] looks at, per layer, averaged over the 12 heads.
main['cls_attention'] = [[r(x, 3) for x in out.attentions[L][0].mean(0)[0]] for L in range(12)]
# One head's arithmetic, in full, for [CLS] in layer 1 (index 0), head 1: query, keys, scores, weights.
L0, hd = 0, 0
x_in = out.hidden_states[L0][0]
sa = bert.encoder.layer[L0].attention.self
with torch.no_grad():
    Q, Kk, V = sa.query(x_in), sa.key(x_in), sa.value(x_in)
s = slice(hd * 64, hd * 64 + 64)  # 12 heads of 64 numbers
q_cls = Q[0, s]
scores = (Kk[:, s] @ q_cls) / math.sqrt(64)
weights = torch.softmax(scores, 0)
mixed = (weights.unsqueeze(1) * V[:, s]).sum(0)
main['head_math'] = {'layer': L0 + 1, 'head': hd + 1, 'q': [r(x, 3) for x in q_cls[:8]],
                     'k': [[r(x, 3) for x in Kk[i, s][:8]] for i in range(len(main['ids']))],
                     'dot': [r(float(Kk[i, s] @ q_cls), 3) for i in range(len(main['ids']))],
                     'scores': [r(x, 3) for x in scores], 'weights': [r(x, 4) for x in weights],
                     'v': [[r(x, 3) for x in V[i, s][:8]] for i in range(len(main['ids']))], 'mixed': [r(x, 3) for x in mixed[:8]]}
# The feed-forward part of layer 1 for [CLS]: 768 in, 3072 in the middle (after GELU), 768 out.
layer = bert.encoder.layer[0]
with torch.no_grad():
    att_out = layer.attention(out.hidden_states[0])[0][0]
    mid = layer.intermediate(att_out.unsqueeze(0))[0][0]
    ffo = layer.output(mid.unsqueeze(0), att_out.unsqueeze(0))[0][0]
main['ffn'] = {'in': [r(x, 3) for x in att_out[0][:K]], 'mid_size': int(mid.shape[0]), 'mid_active': int((mid > 0).sum()),
               'mid': [r(x, 3) for x in mid[:16]], 'out': [r(x, 3) for x in ffo[:K]]}
# [CLS] after each layer: first numbers and how close it already is to the final one.
final = out.hidden_states[-1][0][0]
main['cls_by_layer'] = [{'first': [r(x, 3) for x in hs[0][0][:K]],
                         'like_final': r(torch.nn.functional.cosine_similarity(hs[0][0], final, 0), 3)} for hs in out.hidden_states]
v_app = app_vector(t)
cls_norm = float(final.norm())
main['vector'] = [r(x, 4) for x in v_app]
main['cls_raw_first'] = [r(x, 3) for x in final[:K]]
main['cls_length'] = r(cls_norm, 3)
# The reasoning head's arithmetic, shown in full for answer "4".
h = H['heads']['reasoning']
wrow = np.array(h['weight'][3])
prods = wrow * v_app
main['dot_demo'] = {'head': 'reasoning', 'answer': 4, 'w': [r(x, 3) for x in wrow[:8]], 'v': [r(x, 4) for x in v_app[:8]],
                    'prod': [r(x, 4) for x in prods[:8]], 'sum': r(prods.sum(), 3), 'bias': r(h['bias'][3], 3),
                    'logit': r(prods.sum() + h['bias'][3], 3), 'positive': int((prods > 0).sum()), 'negative': int((prods < 0).sum())}
main['head_sizes'] = {k: [len(hh['weight']), len(hh['weight'][0])] for k, hh in H['heads'].items()}

# ---- A meaning map: test questions the model never trained on, flattened to 2-D -----------------------------
r2, r5 = P / 'data/experiments/finetune-2026-12-14', P / 'data/experiments/finetune-r5'
rows = json.load(open(r2 / 'items-v2.json', encoding='utf8')) + json.load(open(r5 / 'items-r5.json', encoding='utf8')) + json.load(open(r5 / 'items-r7.json', encoding='utf8'))
real = json.load(open(r2 / 'judge/real-scores.json', encoding='utf8'))['runs']
R1 = ('fresh', 'newtest', 'holdout', 'meaning', 'newtricky')
pick = []
for row in rows:
    if row['split'] not in R1 + ('test2', 'test5', 'test7') or row.get('typos'):
        continue
    runs = ([row['judge']] if row['split'] in R1 else []) + real.get(row['id'], [])
    if len(runs) < 3:
        continue
    tiers = [tier_name(x['dims'], x['scenario']) for x in runs[:3]]
    pick.append((row, Counter(tiers).most_common(1)[0][0], Counter(x['scenario'] for x in runs[:3]).most_common(1)[0][0]))
rng = np.random.default_rng(7)
pick = [pick[i] for i in rng.choice(len(pick), size=700, replace=False)]
vecs = np.array([app_vector(text_of(row['question'], row['earlier'])) for row, _, _ in pick])
mu = vecs.mean(0)
U, S, Vt = np.linalg.svd(vecs - mu, full_matrices=False)
xy = (vecs - mu) @ Vt[:2].T
mxy = (v_app - mu) @ Vt[:2].T
data['map'] = {'points': [{'x': r(a, 4), 'y': r(b, 4), 'tier': t_, 'scenario': s_, 'q': row['question'][:90]} for (a, b), (row, t_, s_) in zip(xy, pick)],
               'main': {'x': r(mxy[0], 4), 'y': r(mxy[1], 4)},
               'explained': [r(x, 3) for x in (S[:2] ** 2 / (S ** 2).sum())]}
sims = vecs @ v_app
order = np.argsort(-sims)[:5]
data['neighbours'] = [{'q': pick[i][0]['question'], 'sim': r(sims[i], 3), 'tier': pick[i][1]} for i in order]
far = np.argsort(sims)[:2]
data['far'] = [{'q': pick[i][0]['question'], 'sim': r(sims[i], 3), 'tier': pick[i][1]} for i in far]

# Same tier as the judge's majority on questions the model never trained on (data/experiments/finetune-r5/app-check.ts).
data['accuracy'] = {'rows': [['MES (808)', 90.2], ['General (317)', 82.6], ['Both (1,125)', 88.1], ['Earlier rounds (856)', 91.5]], 'judge': [96.7, 95.6, 96.4, 98.0]}

OUT.parent.mkdir(parents=True, exist_ok=True)
json.dump(data, open(OUT, 'w', encoding='utf8'), separators=(',', ':'))
print('wrote', OUT, f'{OUT.stat().st_size / 1024:.0f} KB')
print('main:', main['tier'], main['score'], main['dims'], 'pieces', main['pieces'])
print('neighbours:', [(n['sim'], n['q'][:50]) for n in data['neighbours']])

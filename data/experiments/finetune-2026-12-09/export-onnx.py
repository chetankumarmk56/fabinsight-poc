# Scratch, Stage 3: exports the fine-tuned model to ONNX (the format the app's runtime reads), makes 8-bit copies,
# and checks they give the same answers as the original on every test question.
# The ONNX graph takes token ids and gives the sentence vector (the first token's vector, scaled to length 1),
# exactly what SentenceTransformer gives. The four small heads stay in heads.json and run in the app.
# Usage: python -I export-onnx.py <fine-tuned dir> <items.json> <out dir>
import json, os, shutil, sys
import numpy as np
import torch
from torch import nn
from sentence_transformers import SentenceTransformer
import onnxruntime as ort
from onnxruntime.quantization import quantize_dynamic, QuantType

src, items_file, out = sys.argv[1:4]
os.makedirs(out, exist_ok=True)
st = SentenceTransformer(src, device='cpu', local_files_only=True).float().eval()
st.max_seq_length = 128
bert = st[0].auto_model
if hasattr(bert, 'set_attn_implementation'):
    bert.set_attn_implementation('eager')
else:
    bert.config._attn_implementation = 'eager'

class Encoder(nn.Module):
    def __init__(self, bert):
        super().__init__()
        self.bert = bert

    def forward(self, input_ids, attention_mask):
        h = self.bert(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=torch.zeros_like(input_ids)).last_hidden_state[:, 0]
        return nn.functional.normalize(h, p=2, dim=-1)

enc = Encoder(bert).eval()
tok = st.tokenizer
sample = tok(['hello there', 'show me the open holds on etch'], padding=True, return_tensors='pt')
fp32 = f'{out}/model-fp32.onnx'
with torch.no_grad():
    torch.onnx.export(enc, (sample['input_ids'], sample['attention_mask']), fp32,
                      input_names=['input_ids', 'attention_mask'], output_names=['embedding'],
                      dynamic_axes={'input_ids': {0: 'batch', 1: 'tokens'}, 'attention_mask': {0: 'batch', 1: 'tokens'}, 'embedding': {0: 'batch'}},
                      opset_version=17, dynamo=False)
print('exported', fp32, os.path.getsize(fp32) // 1_000_000, 'MB', flush=True)

variants = {'fp32': fp32}
for name, kw in {'q8': dict(weight_type=QuantType.QInt8), 'q8-perchannel': dict(weight_type=QuantType.QInt8, per_channel=True),
                 'qu8': dict(weight_type=QuantType.QUInt8)}.items():
    path = f'{out}/model-{name}.onnx'
    quantize_dynamic(fp32, path, **kw)
    variants[name] = path
    print('quantised', name, os.path.getsize(path) // 1_000_000, 'MB', flush=True)

# Every test question (and the validation questions), as the original model sees them.
heads = json.load(open(f'{src}/heads.json', encoding='utf8'))
SCEN, DIMS = heads['scenarios'], heads['dims']
W = {k: (np.array(h['weight'], dtype=np.float64), np.array(h['bias'], dtype=np.float64)) for k, h in heads['heads'].items()}
items = json.load(open(items_file, encoding='utf8'))
rows = [r for r in items if r['split'] != 'practice']

def preds_from(vectors):
    out = {}
    for r, v in zip(rows, vectors):
        row = {}
        for k, (w, b) in W.items():
            z = w @ v.astype(np.float64) + b
            p = np.exp(z - z.max()); p /= p.sum()
            if k == 'scenario':
                row['scenario'] = SCEN[int(p.argmax())]; row['top'] = float(p.max())
            else:
                row[k] = float(p.argmax() + 1) if k == 'context' else float((p * np.arange(1, 6)).sum())
        out[r['key']] = row
    return out

texts = [r['text'] for r in rows]
with torch.no_grad():
    ref = st.encode(texts, batch_size=64, convert_to_numpy=True)
ref_preds = preds_from(ref)
json.dump({'preds': ref_preds}, open(f'{out}/preds-torch.json', 'w', encoding='utf8'))

def run(path):
    sess = ort.InferenceSession(path, providers=['CPUExecutionProvider'])
    vecs = []
    for i in range(0, len(texts), 64):
        t = tok(texts[i:i + 64], padding=True, truncation=True, max_length=128, return_tensors='np')
        vecs.append(sess.run(['embedding'], {'input_ids': t['input_ids'].astype(np.int64), 'attention_mask': t['attention_mask'].astype(np.int64)})[0])
    return np.concatenate(vecs)

rnd = lambda x: min(5, max(1, round(x)))
for name, path in variants.items():
    v = run(path)
    cos = (v * ref).sum(1)
    p = preds_from(v)
    json.dump({'preds': p}, open(f'{out}/preds-{name}.json', 'w', encoding='utf8'))
    same = sum(p[k]['scenario'] == ref_preds[k]['scenario'] and all(rnd(p[k][d]) == rnd(ref_preds[k][d]) for d in DIMS) for k in p)
    print(f'{name}: vector likeness to the original min {cos.min():.4f} mean {cos.mean():.5f}; same scenario and scores on {same}/{len(p)}', flush=True)

tok.save_pretrained(f'{out}/tokenizer')
shutil.copy(f'{src}/heads.json', f'{out}/heads.json')
print('done')

# Every head's chances for every validation and test question, from one app-ready model folder (ONNX, as the app
# runs it), saved for combining models. Usage (from the project folder):
#   python -I data/experiments/finetune-2026-12-14/probs.py <model dir> <out.npz>
import json, sys
import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer

model_dir, out = sys.argv[1:3]
here = 'data/experiments/finetune-2026-12-14/'
rows = [r for r in json.load(open(here + 'items-v2.json', encoding='utf8')) if r['split'] not in ('train', 'train2')]
tok = AutoTokenizer.from_pretrained(here + 'onnx-v2/tokenizer')
sess = ort.InferenceSession(model_dir + '/model.onnx', providers=['CPUExecutionProvider'])
H = json.load(open(model_dir + '/heads.json', encoding='utf8'))
vecs = []
for i in range(0, len(rows), 64):
    t = tok([r['text'] for r in rows[i:i + 64]], padding=True, truncation=True, max_length=128, return_tensors='np')
    vecs.append(sess.run(['embedding'], {'input_ids': t['input_ids'].astype(np.int64), 'attention_mask': t['attention_mask'].astype(np.int64)})[0])
V = np.concatenate(vecs).astype(np.float64)
res = {'keys': np.array([r['key'] for r in rows])}
for k, h in H['heads'].items():
    z = V @ np.array(h['weight']).T + np.array(h['bias'])
    e = np.exp(z - z.max(1, keepdims=True))
    res[k] = e / e.sum(1, keepdims=True)
np.savez(out, **res)
print(len(rows), 'questions', out)

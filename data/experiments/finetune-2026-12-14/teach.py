# The teacher's chances for every question (training, validation and test), from a fine-tuned model saved by
# finetune-v3.py (SentenceTransformer folder + heads.json), for training a smaller student on them.
# Usage (from this folder): python -I teach.py <model dir> <prefix|-> <items.json> <out.npz>
import json, sys
import numpy as np
import torch
from sentence_transformers import SentenceTransformer

model_dir, prefix, items_file, out = sys.argv[1:5]
prefix = '' if prefix == '-' else prefix
torch.set_num_threads(4)
rows = json.load(open(items_file, encoding='utf8'))
st = SentenceTransformer(model_dir, device='cpu', local_files_only=True).float().eval()
st.max_seq_length = 128
H = json.load(open(f'{model_dir}/heads.json', encoding='utf8'))['heads']
with torch.no_grad():
    V = st.encode([prefix + r['text'] for r in rows], batch_size=32, convert_to_numpy=True).astype(np.float64)
res = {'keys': np.array([r['key'] for r in rows])}
for k, h in H.items():
    z = V @ np.array(h['weight']).T + np.array(h['bias'])
    e = np.exp(z - z.max(1, keepdims=True))
    res[k] = e / e.sum(1, keepdims=True)
np.savez(out, **res)
print(len(rows), 'questions ->', out)

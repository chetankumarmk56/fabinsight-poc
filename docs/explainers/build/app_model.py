# The fine-tuned bge-base the app runs, for the explainers: the ONNX session, the tokenizer, the heads, the app's tier
# rule, and the same model rebuilt in PyTorch from the app's own 8-bit file, so its insides (attention, layers) can be shown.
import json, sys
from pathlib import Path
import numpy as np
import onnx
import onnxruntime as ort
import torch
from onnx import numpy_helper
from tokenizers import Tokenizer
from transformers import AutoConfig, BertModel

P = Path(__file__).resolve().parents[3]
APP = P / 'models/fine-tuned-bge-base'
BASE = P / 'data/models/train/BAAI/bge-base-en-v1.5'  # BAAI's original, before fine-tuning
sys.path.insert(0, str(P / 'data/experiments/finetune-r5'))
from rule7 import tier as tier_no, W  # the app's rule (src/agent/budget.ts)
from texts6 import text6 as text_of  # up to three earlier questions, then the question

TIERS = ['Fast', 'Balanced', 'Deep']
MAX_TOKENS = 256
tok = Tokenizer.from_file(str(APP / 'tokenizer.json'))
H = json.load(open(APP / 'heads.json', encoding='utf8'))
H['heads'].pop('tier', None)  # used in training only; the app ignores it
raw = b''.join(f.read_bytes() for f in sorted(APP.glob('model.onnx*')))
sess = ort.InferenceSession(raw, providers=['CPUExecutionProvider'])


def app_vector(text):
    ids = tok.encode(text).ids
    if len(ids) > MAX_TOKENS:
        ids = ids[:MAX_TOKENS - 1] + ids[-1:]
    return sess.run(['embedding'], {'input_ids': np.array([ids], dtype=np.int64), 'attention_mask': np.ones((1, len(ids)), dtype=np.int64)})[0][0].astype(np.float64)


def tier_name(dims, scenario):
    return TIERS[tier_no(dims, scenario)]


def score_of(dims):  # a context score counts only for a real follow-up (4 or 5)
    return round(sum(W[k] * (1 if k == 'context' and dims[k] < 4 else dims[k]) for k in W), 2)


def app_bert():
    """The app's model as a PyTorch BertModel, checked against the ONNX file on a few questions."""
    inits = {i.name: numpy_helper.to_array(i) for i in onnx.load_from_string(raw).graph.initializer}
    state = {k.removeprefix('bert.'): v for k, v in inits.items() if k.startswith('bert.') and not k.endswith(('_q8', '_scale'))}
    word = 'bert.embeddings.word_embeddings.weight'
    state['embeddings.word_embeddings.weight'] = inits[word + '_q8'].astype(np.float32) * inits[word + '_scale']
    tables = sorted((k for k in inits if 'MatMul' in k and k.endswith('_q8')), key=lambda k: int(k.split('_')[1]))
    parts = ('attention.self.query', 'attention.self.key', 'attention.self.value', 'attention.output.dense', 'intermediate.dense', 'output.dense')
    assert len(tables) == 12 * len(parts)
    for i, k in enumerate(tables):
        w = inits[k].astype(np.float32) * inits[k.removesuffix('_q8') + '_scale']
        state[f'encoder.layer.{i // 6}.{parts[i % 6]}.weight'] = w.T.copy()
    cfg = AutoConfig.from_pretrained(str(BASE), local_files_only=True)
    cfg._attn_implementation = 'eager'
    bert = BertModel(cfg, add_pooling_layer=False).eval()
    missing, extra = bert.load_state_dict({k: torch.tensor(np.array(v)) for k, v in state.items()}, strict=False)
    assert not extra and all('position_ids' in m or 'token_type_ids' in m for m in missing), (missing, extra)
    for q in ('How many lots are on hold right now?', 'Why did probe yield dip last week?', 'write a SQL query to count lots on hold by reason'):
        ids = torch.tensor([tok.encode(q).ids])
        with torch.no_grad():
            v = torch.nn.functional.normalize(bert(ids, attention_mask=torch.ones_like(ids)).last_hidden_state[0, 0], dim=0).numpy()
        gap = np.abs(v - app_vector(q)).max()
        assert gap < 1e-5, f'the rebuilt model differs from the app by {gap}'
    print(f'rebuilt model matches the app (largest difference {gap:.1e})')
    return bert


if __name__ == '__main__':
    app_bert()

# Scratch, Stage 3: an 8-bit copy that stores the big weight tables as 8-bit numbers (one scale per column, or per
# row for the word table) but turns them back into ordinary numbers before using them, so the sums are done at full
# precision. Only the stored weights are rounded, not every intermediate result, unlike the usual 8-bit models.
# Usage: python -I quantise-weights.py <model-fp32.onnx> <out.onnx>
import sys
import numpy as np
import onnx
from onnx import helper, numpy_helper, TensorProto

src, dst = sys.argv[1:3]
m = onnx.load(src)
g = m.graph
inits = {i.name: i for i in g.initializer}
uses = {}
for n in g.node:
    for x in n.input:
        uses.setdefault(x, []).append(n)

new_nodes, drop, word = [], set(), []
for n in list(g.node):
    if n.op_type == 'MatMul' and n.input[1] in inits:
        w = numpy_helper.to_array(inits[n.input[1]])
        if w.ndim != 2 or w.size < 10_000 or len(uses[n.input[1]]) != 1:
            continue
        scale = np.maximum(np.abs(w).max(axis=0), 1e-12) / 127.0
        q = np.clip(np.round(w / scale), -127, 127).astype(np.int8)
        name = n.input[1]
        g.initializer.extend([numpy_helper.from_array(q, f'{name}_q8'), numpy_helper.from_array(scale.astype(np.float32), f'{name}_scale')])
        # Plain Cast and Mul on stored numbers: the runtime works these out once, when it loads the model.
        new_nodes += [helper.make_node('Cast', [f'{name}_q8'], [f'{name}_f'], to=TensorProto.FLOAT, name=f'{name}_cast'),
                      helper.make_node('Mul', [f'{name}_f', f'{name}_scale'], [name], name=f'{name}_rescale')]
        drop.add(name)
    elif n.op_type == 'Gather' and n.input[0] in inits:
        w = numpy_helper.to_array(inits[n.input[0]])
        if w.ndim != 2 or w.shape[0] < 10_000:
            continue  # only the word table; the small position table stays as it is
        name, ids, out = n.input[0], n.input[1], n.output[0]
        word.append(name)
        scale = np.maximum(np.abs(w).max(axis=1), 1e-12) / 127.0
        q = np.clip(np.round(w / scale[:, None]), -127, 127).astype(np.int8)
        g.initializer.extend([numpy_helper.from_array(q, f'{name}_q8'), numpy_helper.from_array(scale.astype(np.float32)[:, None], f'{name}_scale')])
        # Pick the 8-bit rows and their scales, then multiply: only the rows a question uses are turned back.
        n.input[0] = f'{name}_q8'
        n.output[0] = f'{out}_q8'
        new_nodes += [
            helper.make_node('Gather', [f'{name}_scale', ids], [f'{out}_scale'], name=f'{name}_gather_scale'),
            helper.make_node('Cast', [f'{out}_q8'], [f'{out}_f'], to=TensorProto.FLOAT, name=f'{name}_cast'),
            helper.make_node('Mul', [f'{out}_f', f'{out}_scale'], [out], name=f'{name}_rescale'),
        ]
        drop.add(name)

keep = [i for i in g.initializer if i.name not in drop]
del g.initializer[:]
g.initializer.extend(keep)
# Topological order: the new nodes only read initializers and graph inputs or the Gather they follow; put them first,
# then sort the rest as they were (the rescale nodes depend on the 8-bit Gather, so they go after it).
weights_nodes = [n for n in new_nodes if n.name.endswith(('_cast', '_rescale')) and not any(n.name.startswith(gn) for gn in word)]
gathers = [n for n in new_nodes if n not in weights_nodes]
dqs = weights_nodes
nodes = list(g.node)
del g.node[:]
g.node.extend(dqs)
for n in nodes:
    g.node.append(n)
    if n.op_type == 'Gather' and n.output[0].endswith('_q8'):
        g.node.extend(x for x in gathers if f'{n.output[0][:-3]}' in x.output[0] or n.output[0] in x.input)
onnx.checker.check_model(m)
onnx.save(m, dst)
print('saved', dst, 'with', len(dqs) // 2, 'weight tables and', len(gathers) // 3, 'word table in 8 bits')

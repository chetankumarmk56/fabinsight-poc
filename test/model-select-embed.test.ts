// The embeddings experiment's maths (src/agent/model-select-embed.ts), on small made-up
// vectors, so no model is downloaded. Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearest, predict, similarity, trainClassifiers, vote, type Example } from '../src/agent/model-select-embed.ts';

const unit = (v: number[]) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const ex = (id: string, v: number[], scenario: Example['scenario'], r: number, s: number, o: number): Example =>
  ({ id, text: id, vector: unit(v), scenario, dims: { reasoning: r, subtasks: s, output: o, context: 1 } });

// Two clusters: "why" questions near [1, 0, 0], lookups near [0, 1, 0].
const EXAMPLES = [
  ex('why1', [1, 0.1, 0], 'root_cause', 4, 4, 3), ex('why2', [0.9, 0, 0.1], 'root_cause', 5, 4, 3), ex('why3', [1, 0, 0.2], 'root_cause', 4, 4, 3),
  ex('look1', [0, 1, 0.1], 'lookup', 1, 1, 1), ex('look2', [0.1, 1, 0], 'lookup', 1, 1, 2), ex('look3', [0, 0.9, 0.2], 'lookup', 2, 2, 2),
];

test('similarity: 1 for the same direction, 0 for unrelated', () => {
  assert.ok(Math.abs(similarity(unit([1, 0]), unit([2, 0])) - 1) < 1e-9);
  assert.ok(Math.abs(similarity(unit([1, 0]), unit([0, 3]))) < 1e-9);
});

test('nearest: the closest examples first, and one can be left out', () => {
  const nb = nearest(EXAMPLES, unit([1, 0.05, 0.05]), 3);
  assert.deepEqual(nb.map((n) => n.example.id).sort(), ['why1', 'why2', 'why3']);
  assert.ok(nb[0]!.similarity >= nb[1]!.similarity && nb[1]!.similarity >= nb[2]!.similarity);
  assert.ok(!nearest(EXAMPLES, unit([1, 0, 0]), 6, 'why1').some((n) => n.example.id === 'why1'));
});

test('vote: the nearest examples decide the scenario and average the scores', () => {
  const v = vote(nearest(EXAMPLES, unit([1, 0.05, 0.05]), 3));
  assert.equal(v.scenario, 'root_cause');
  assert.ok(v.reasoning > 4 && v.reasoning < 5);
  assert.equal(Math.round(v.subtasks), 4);
  assert.ok(v.share > 0.99 && v.top > 0.99);
  // With neighbours from both clusters, the closer ones weigh more.
  const mixed = vote(nearest(EXAMPLES, unit([0.3, 1, 0]), 6));
  assert.equal(mixed.scenario, 'lookup');
});

test('classifier: learns which direction means which scenario and scores', () => {
  const c = trainClassifiers(EXAMPLES, 1e-3);
  const why = predict(c, unit([1, 0.2, 0.1]));
  const look = predict(c, unit([0.1, 1, 0.1]));
  assert.equal(why.scenario, 'root_cause');
  assert.equal(look.scenario, 'lookup');
  assert.ok(why.reasoning > 3.5 && look.reasoning < 2);
  assert.ok(why.share > 0.5 && why.share <= 1);
});

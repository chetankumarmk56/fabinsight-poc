# Fine-tuned bge-base: Auto's backup

The small model that sizes up a question on Auto when the AI judge is down or switched off. It gives the judge's scenario and its reasoning, subtasks, output and context scores, with no model call. [src/agent/model-select-tuned.ts](../../src/agent/model-select-tuned.ts) runs it.

| File | What it is |
|---|---|
| `model.onnx.part-00`, `.part-01` | The model in 8 bits (111 MB), in two parts because GitHub takes files up to 100 MB; the app joins them. It takes word pieces and gives 768 numbers that capture what the question means. |
| `tokenizer.json`, `tokenizer_config.json` | Its word list, which splits a question into word pieces. |
| `heads.json` | Six small tables of weights that turn the 768 numbers into chances for each scenario, for each score from 1 to 5, and for the `level` of model the question needs, which picks the tier. (Another, `tier`, was used in training only; the app ignores it.) |

**Where it came from**
- **Base model:** [BAAI/bge-base-en-v1.5](https://huggingface.co/BAAI/bge-base-en-v1.5), MIT licence.
- **Training:** fine-tuned on 15 December 2026 (round 9, `base-v9s1`) on 22,195 questions, each with the AI judge's own score (Haiku 5.5, exactly as the app asks it): about 15,400 MES questions from end users and developers, and 6,800 general ones only lightly related to MES. It reads up to three earlier questions before the new one, as the judge does. Earlier models are kept on the laptop: the first (10 December) in `data/models/fine-tuned-bge-small-v1-backup/`, round 2 (14 December, trained on Haiku helpers' scores) in `data/models/fine-tuned-bge-small-v2-backup/`, round 4 (14 December) in `data/models/fine-tuned-bge-small-v4r-backup/`, and round 8 (15 December, the last bge-small) in `data/models/fine-tuned-bge-small-v8-backup/`.
- **Level table:** added on 21 December 2026, fitted on 3,000 of the training questions with the level the AI judge names for each. Nothing else in the model changed.
- **Export:** to ONNX, keeping the weights in 8 bits but working out the sums at full precision.

[docs/fine-tuning-experiment.md](../../docs/fine-tuning-experiment.md) has how it was trained and how often it agrees with the judge. To check it again, run `npm run auto-eval:tuned`.

#!/bin/sh
# Round 3: turns the trained model into the app's format, as in round 1: ONNX, then the 8-bit copy the app uses
# (weights stored in 8 bits, sums at full precision), with the same tokenizer files as the current model.
# Usage (from this folder): sh package-v3.sh
set -e
R=../finetune-2026-12-09
python -I $R/export-onnx.py ../../models/finetuned/bge-small-v3 items-v2-tests.json onnx-v3
python -I $R/quantise-weights.py onnx-v3/model-fp32.onnx onnx-v3/model.onnx
mkdir -p ../../models/candidate-v3
cp onnx-v3/model.onnx onnx-v3/heads.json ../../models/candidate-v3/
cp ../../../models/fine-tuned-bge-small/tokenizer.json ../../../models/fine-tuned-bge-small/tokenizer_config.json ../../models/candidate-v3/
ls -la ../../models/candidate-v3

#!/bin/sh
# Round 2: turns the trained model into the app's format, as in round 1: ONNX, then the 8-bit copy the app uses
# (weights stored in 8 bits, sums at full precision), with the same tokenizer files as the current model.
# Usage (from this folder): sh package.sh
set -e
R=../finetune-2026-12-09
python -I $R/export-onnx.py ../../models/finetuned/bge-small-v2 items-v2-tests.json onnx-v2
python -I $R/quantise-weights.py onnx-v2/model-fp32.onnx onnx-v2/model.onnx
mkdir -p ../../models/candidate-v2
cp onnx-v2/model.onnx onnx-v2/heads.json ../../models/candidate-v2/
cp ../../../models/fine-tuned-bge-small/tokenizer.json ../../../models/fine-tuned-bge-small/tokenizer_config.json ../../models/candidate-v2/
ls -la ../../models/candidate-v2

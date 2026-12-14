#!/bin/sh
# Round 4 (real-judge answers): turns the trained model into the app's format, as in round 1: ONNX, then the 8-bit copy the app uses
# (weights stored in 8 bits, sums at full precision), with the same tokenizer files as the current model.
# Usage (from this folder): sh package-v4.sh
set -e
R=../finetune-2026-12-09
python -I $R/export-onnx.py ../../models/finetuned/bge-small-v4 items-v2-tests.json onnx-v4
python -I $R/quantise-weights.py onnx-v4/model-fp32.onnx onnx-v4/model.onnx
mkdir -p ../../models/candidate-v4
cp onnx-v4/model.onnx onnx-v4/heads.json ../../models/candidate-v4/
cp ../../../models/fine-tuned-bge-small/tokenizer.json ../../../models/fine-tuned-bge-small/tokenizer_config.json ../../models/candidate-v4/
ls -la ../../models/candidate-v4

#!/bin/sh
# bge-base (round 3 answers): turns the trained model into the app's format, as in round 1: ONNX, then the 8-bit copy the app uses
# (weights stored in 8 bits, sums at full precision), with the same tokenizer files as the current model.
# Usage (from this folder): sh package-base.sh
set -e
R=../finetune-2026-12-09
python -I $R/export-onnx.py ../../models/finetuned/bge-base-v3 items-v2-tests.json onnx-base
python -I $R/quantise-weights.py onnx-base/model-fp32.onnx onnx-base/model.onnx
mkdir -p ../../models/candidate-base
cp onnx-base/model.onnx onnx-base/heads.json ../../models/candidate-base/
cp ../../../models/fine-tuned-bge-small/tokenizer.json ../../../models/fine-tuned-bge-small/tokenizer_config.json ../../models/candidate-base/
ls -la ../../models/candidate-base

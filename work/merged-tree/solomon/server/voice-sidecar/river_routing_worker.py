#!/usr/bin/env python3
"""Background River challenger for verified Solomon routing outcomes."""

from __future__ import annotations
import json
import sys
from river import feature_extraction, linear_model, multiclass

models = {}


def new_model():
    return feature_extraction.BagOfWords(lowercase=True) | multiclass.OneVsRestClassifier(linear_model.LogisticRegression())


def refresh(tenant, examples):
    split = max(1, int(len(examples) * 0.8))
    training, holdout = examples[:split], examples[split:]
    model = new_model()
    for _ in range(12):
        for row in training:
            model.learn_one(str(row["text"]), str(row["route"]))
    correct = sum(model.predict_one(str(row["text"])) == str(row["route"]) for row in holdout)
    accuracy = correct / len(holdout) if holdout else 0.0
    # A weak challenger is retained only as a diagnostic. Solomon will not ask
    # it for predictions until the held-out validation threshold is met.
    models[tenant] = {"model": model, "accuracy": accuracy, "examples": len(examples)}
    return {"state": "READY" if accuracy >= 0.75 else "VALIDATION_HELD", "validationAccuracy": accuracy, "examples": len(examples)}


def predict(tenant, text):
    record = models.get(tenant)
    if not record or record["accuracy"] < 0.75:
        return {"state": "NOT_READY"}
    probabilities = record["model"].predict_proba_one(text)
    ranked = sorted(probabilities.items(), key=lambda item: item[1], reverse=True)
    if not ranked:
        return {"state": "NO_PREDICTION"}
    route, probability = ranked[0]
    margin = probability - (ranked[1][1] if len(ranked) > 1 else 0.0)
    return {"state": "PREDICTED", "route": route, "probability": probability, "margin": margin, "validationAccuracy": record["accuracy"], "examples": record["examples"]}


for line in sys.stdin:
    request_id = "unknown"
    try:
        message = json.loads(line)
        request_id = str(message.get("id", "unknown"))
        tenant = str(message.get("tenantId", ""))
        if not tenant:
            raise ValueError("TENANT_REQUIRED")
        if message.get("kind") == "refresh":
            result = refresh(tenant, list(message.get("examples", [])))
        elif message.get("kind") == "predict":
            result = predict(tenant, str(message.get("text", "")))
        else:
            raise ValueError("UNKNOWN_OPERATION")
        response = {"id": request_id, "ok": True, **result}
    except Exception as exc:
        response = {"id": request_id, "ok": False, "state": "ERROR", "error": str(exc)[:240]}
    print(json.dumps(response, separators=(",", ":")), flush=True)

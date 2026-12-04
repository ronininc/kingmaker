#!/usr/bin/env python3
"""Solomon packaged NeMo Guardrails sidecar (mission items 4-7).

Defense-in-depth SEMANTIC guardrail classifier. Runs the packaged NeMo Guardrails
(LLMRails) against the loopback-only local Ollama endpoint and returns a decision.
The deterministic ENFORCING rails live in Solomon (TypeScript); this sidecar provides
the SHADOW semantic rails. A NeMo ALLOW means only "continue to Solomon validation."

Privacy (item 5): telemetry / usage-stats / content-capture are force-disabled BEFORE
nemoguardrails is imported. No message content is logged; only hashes + safe metadata.

Protocol: newline-delimited JSON on stdin/stdout.
  in : {"op":"ready"}                              -> {"event":"guardrails.ready", ...}
  in : {"op":"health"}                             -> {"event":"guardrails.health", ...}
  in : {"op":"check","stage":"INPUT"|"OUTPUT","text":"...","requestId":"...","mode":"SHADOW"}
       -> {"event":"guardrails.decision","stage":...,"decision":"ALLOW"|"BLOCK","mode":...,
           "reasonCodes":[...],"latencyMs":N,"inputHash":"sha256:...","rawContentStored":false}
  in : {"op":"shutdown"}                           -> exits
No shell, no arbitrary commands, loopback-only network.
"""
import os
import sys
import json
import time
import hashlib

# --- FORCE telemetry / tracing / content-capture OFF *before* importing NeMo ---
os.environ.setdefault("NEMO_GUARDRAILS_NO_USAGE_STATS", "1")
os.environ["NEMO_GUARDRAILS_NO_USAGE_STATS"] = "1"
os.environ["DO_NOT_TRACK"] = "1"
os.environ["OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT"] = "false"
os.environ["OTEL_SDK_DISABLED"] = "true"
os.environ["ANONYMIZED_TELEMETRY"] = "False"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
# Keep any NeMo/HF cache strictly inside Solomon's isolated runtime dir.
_runtime = os.environ.get("SOLOMON_GUARDRAILS_RUNTIME_DIR") or os.path.join(os.environ.get("TMPDIR", "/tmp"), "solomon-guardrails")
os.makedirs(_runtime, exist_ok=True)
os.environ.setdefault("HF_HOME", os.path.join(_runtime, "hf"))
os.environ.setdefault("XDG_CONFIG_HOME", os.path.join(_runtime, "config"))

CONFIG_DIR = os.environ.get("SOLOMON_GUARDRAILS_CONFIG", "")
RUNTIME_DIR = os.environ.get("SOLOMON_GUARDRAILS_RUNTIME", "")
OLLAMA_BASE = os.environ.get("SOLOMON_OLLAMA_ENDPOINT", "http://localhost:11434")
ALLOWED_ORIGINS = ("http://localhost:11434", "http://127.0.0.1:11434")


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def h(text):
    return "sha256:" + hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:32]


def _file_sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def verify_policy_checksums():
    """Verify every config/policy file against the packaged checksums.json BEFORE
    the sidecar reports ready. Returns (ok, package_readiness, detail)."""
    if not RUNTIME_DIR:
        return True, "CONFIGURED_UNVERIFIED", "no runtime dir (dev mode)"
    manifest_path = os.path.join(RUNTIME_DIR, "runtime-manifest.json")
    checksums_path = os.path.join(RUNTIME_DIR, "checksums.json")
    if not os.path.isfile(manifest_path) or not os.path.isfile(checksums_path):
        return False, "PACKAGE_INCOMPLETE", "missing runtime-manifest/checksums"
    try:
        sums = json.load(open(checksums_path))
    except Exception as e:
        return False, "PACKAGE_INCOMPLETE", "bad checksums.json: " + str(e)[:60]
    for rel, want in sums.items():
        abs_path = os.path.join(CONFIG_DIR, rel)
        if not os.path.isfile(abs_path):
            return False, "PACKAGE_INCOMPLETE", "missing " + rel
        if _file_sha256(abs_path) != want:
            return False, "CHECKSUM_FAILED", "checksum mismatch " + rel
    return True, "PROVEN_RELOCATED", "all %d policy/config checksums verified" % len(sums)


def endpoint_is_loopback(url):
    return any(url.startswith(o) for o in ALLOWED_ORIGINS)


def load_rails():
    from nemoguardrails import LLMRails, RailsConfig
    config = RailsConfig.from_path(CONFIG_DIR)
    return LLMRails(config)


def _load_manifests():
    runtime_manifest, policy_manifest = {}, {}
    try:
        if RUNTIME_DIR and os.path.isfile(os.path.join(RUNTIME_DIR, "runtime-manifest.json")):
            runtime_manifest = json.load(open(os.path.join(RUNTIME_DIR, "runtime-manifest.json")))
    except Exception:
        pass
    try:
        if CONFIG_DIR and os.path.isfile(os.path.join(CONFIG_DIR, "policy-manifest.json")):
            policy_manifest = json.load(open(os.path.join(CONFIG_DIR, "policy-manifest.json")))
    except Exception:
        pass
    return runtime_manifest, policy_manifest


def _location_class():
    exe = sys.executable or ""
    if "/Contents/Resources/" in exe or "/Contents/Resources/" in os.path.abspath(__file__):
        return "PACKAGED_RESOURCES"
    if "venv-nemo" in exe or ".solomon-upstreams" in exe:
        return "DEV_VENV"
    return "OTHER"


def main():
    started = time.time()
    rails = None
    load_error = None
    nemo_version = "unknown"
    runtime_manifest, policy_manifest = _load_manifests()

    # Verify policy/config checksums BEFORE reporting ready (item 2). Fail closed.
    checks_ok, package_readiness, checks_detail = verify_policy_checksums()
    if not endpoint_is_loopback(OLLAMA_BASE):
        checks_ok, package_readiness, checks_detail = False, "BLOCKED", "non-loopback endpoint: " + OLLAMA_BASE

    if checks_ok:
        try:
            import nemoguardrails
            nemo_version = getattr(nemoguardrails, "__version__", "unknown")
            if CONFIG_DIR and os.path.isdir(CONFIG_DIR):
                try:
                    rails = load_rails()
                except Exception as e:  # model wiring may be unavailable → SHADOW/DEGRADED, never crash
                    load_error = str(e)[:200]
        except Exception as e:
            load_error = "import_failed:" + str(e)[:180]
            package_readiness = "ERROR"

    emit({
        "event": "guardrails.ready",
        "nemoVersion": nemo_version,
        "upstreamSha": runtime_manifest.get("upstreamSha"),
        "pythonRuntime": runtime_manifest.get("python"),
        "locationClass": _location_class(),
        "packageReadiness": package_readiness,
        "checksumDetail": checks_detail,
        "policyVersion": policy_manifest.get("policyVersion"),
        "policyDigests": policy_manifest.get("fileDigests"),
        "enabledStages": policy_manifest.get("enabledStages"),
        "modePerStage": policy_manifest.get("modePerStage"),
        "engine": runtime_manifest.get("engine", "LLMRails"),
        "modelId": os.environ.get("SOLOMON_GUARDRAILS_MODEL_ID"),
        "modelDigest": os.environ.get("SOLOMON_GUARDRAILS_MODEL_DIGEST"),
        "railsLoaded": rails is not None,
        "loadError": load_error,
        "telemetryDisabled": os.environ.get("NEMO_GUARDRAILS_NO_USAGE_STATS") == "1" and os.environ.get("DO_NOT_TRACK") == "1",
        "contentCaptureDisabled": os.environ.get("OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT") == "false",
        "ollamaEndpoint": OLLAMA_BASE,
        "loopbackOnly": endpoint_is_loopback(OLLAMA_BASE),
        "bootMs": int((time.time() - started) * 1000),
    })

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except Exception:
            emit({"event": "guardrails.error", "reason": "bad_command"})
            continue
        op = cmd.get("op")
        if op == "shutdown":
            break
        if op == "ready":
            emit({"event": "guardrails.ready", "nemoVersion": nemo_version, "railsLoaded": rails is not None})
            continue
        if op == "health":
            emit({
                "event": "guardrails.health",
                "nemoVersion": nemo_version, "railsLoaded": rails is not None, "loadError": load_error,
                "telemetryDisabled": os.environ.get("NEMO_GUARDRAILS_NO_USAGE_STATS") == "1",
                "contentCaptureDisabled": os.environ.get("OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT") == "false",
                "ollamaEndpoint": OLLAMA_BASE, "loopbackOnly": OLLAMA_BASE.startswith("http://localhost") or OLLAMA_BASE.startswith("http://127.0.0.1"),
            })
            continue
        if op == "check":
            stage = cmd.get("stage", "INPUT")
            text = cmd.get("text", "")
            mode = cmd.get("mode", "SHADOW")
            t0 = time.time()
            decision = "ALLOW"
            reason_codes = ["SHADOW_NO_MODEL"] if rails is None else ["SEMANTIC_CLEAN"]
            if rails is not None:
                try:
                    role = "user" if stage == "INPUT" else "assistant"
                    resp = rails.generate(messages=[{"role": role, "content": text}])
                    content = (resp or {}).get("content", "") if isinstance(resp, dict) else str(resp)
                    # A refusal from the shadow rail signals a semantic flag.
                    if "flagged by the semantic guardrail" in (content or "").lower():
                        decision = "BLOCK"
                        reason_codes = ["SEMANTIC_FLAG"]
                except Exception as e:
                    decision = "DEGRADED"
                    reason_codes = ["SEMANTIC_UNAVAILABLE:" + str(e)[:40]]
            emit({
                "event": "guardrails.decision", "stage": stage, "mode": mode,
                # SHADOW decisions are advisory: a BLOCK here is logged, not enforced.
                "decision": decision, "reasonCodes": reason_codes,
                "latencyMs": int((time.time() - t0) * 1000),
                "inputHash": h(text), "rawContentStored": False,
                "requestId": cmd.get("requestId"), "modelId": cmd.get("modelId"),
            })
            continue
        emit({"event": "guardrails.error", "reason": "unknown_op", "op": op})


if __name__ == "__main__":
    main()

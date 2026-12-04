#!/usr/bin/env python3
"""Solomon ⇄ DimOS skill-discovery sidecar.

DimOS (dimensionalOS) is an agent-native OS for generalist robotics: modules declare typed `In[T]`
streams and expose SKILL PRIMITIVES (methods tagged `__skill__`) that its MCP server publishes as
tools. This sidecar is Solomon's read-only window onto that catalog.

DISCOVERY IS STATIC AND HARDWARE-FREE: it imports module classes and inspects them for `__skill__`
methods. It NEVER instantiates a module, never opens a camera, never energises a motor, and never
invokes a skill. Enumerating what a robot COULD do must not move the robot.

Execution is deliberately NOT implemented here. DimOS skills drive physical hardware (grasping,
pick-and-place, camera), so under Solomon's doctrine they are proposal-gated: propose → operator
confirms → execute. Solomon's governed action path owns that decision, not this process.

Protocol (JSON lines):
  stdin:   {"op":"discover"}            → dimos.catalog {modules:[...], skills:[...]}
           {"op":"readiness"}           → dimos.readiness {installed, version, python}
           {"op":"shutdown"}
  stdout:  dimos.catalog / dimos.readiness / dimos.error
"""
import sys
import os
import json
import time
import inspect
import importlib
import pkgutil

SESSION_ID = os.environ.get("SOLOMON_DIMOS_SESSION", "dimos-session")
# Packages worth scanning for skills. Kept explicit so discovery never walks the whole tree
# (which would import GPU/robot drivers as a side effect).
SCAN_PACKAGES = [
    "dimos.hardware.sensors.camera",
    "dimos.manipulation",
    "dimos.experimental.security_demo",
]

_seq = 0


def emit(event, **fields):
    global _seq
    _seq += 1
    rec = {"event": event, "sessionId": SESSION_ID, "seq": _seq, "ts": time.time()}
    rec.update(fields)
    sys.stdout.write(json.dumps(rec) + "\n")
    sys.stdout.flush()


def _iter_modules(pkg_name):
    """Yield importable submodule names under a package, tolerating import failures."""
    try:
        pkg = importlib.import_module(pkg_name)
    except Exception as e:  # noqa: BLE001
        emit("dimos.error", reason="package_import_failed", detail=f"{pkg_name}: {str(e)[:90]}")
        return
    yield pkg_name, pkg
    path = getattr(pkg, "__path__", None)
    if not path:
        return
    for _, name, _ in pkgutil.iter_modules(path):
        full = f"{pkg_name}.{name}"
        try:
            yield full, importlib.import_module(full)
        except Exception as e:  # noqa: BLE001
            emit("dimos.error", reason="module_import_skipped", detail=f"{full}: {str(e)[:90]}")


def discover():
    """Statically collect every `__skill__`-tagged method. No module is instantiated."""
    skills = []
    modules_seen = []
    for pkg in SCAN_PACKAGES:
        for mod_name, mod in _iter_modules(pkg):
            found_here = 0
            for cls_name, cls in inspect.getmembers(mod, inspect.isclass):
                if getattr(cls, "__module__", "") != mod_name:
                    continue  # only classes defined here, not re-exports
                for fn_name, fn in inspect.getmembers(cls, callable):
                    if not hasattr(fn, "__skill__"):
                        continue
                    doc = (inspect.getdoc(fn) or "").split("\n")[0][:160]
                    skills.append({
                        "className": cls_name,
                        "funcName": fn_name,
                        "module": mod_name,
                        "uses": list(getattr(fn, "__skill_uses__", ()) or ()),
                        "lifecycle": getattr(fn, "__skill_lifecycle__", "instant"),
                        "description": doc,
                        # Every DimOS skill actuates hardware or sensors → never auto-run.
                        "governance": "PROPOSE_CONFIRM_EXECUTE",
                    })
                    found_here += 1
            if found_here:
                modules_seen.append({"module": mod_name, "skills": found_here})
    emit("dimos.catalog", modules=modules_seen, skills=skills, skillCount=len(skills))


def readiness():
    try:
        import dimos  # noqa: F401
        version = getattr(dimos, "__version__", "unknown")
        installed = True
    except Exception as e:  # noqa: BLE001
        version, installed = f"import_failed:{str(e)[:60]}", False
    emit("dimos.readiness", installed=installed, version=version,
         python=sys.version.split()[0], executes=False,
         note="discovery only — skill execution is proposal-gated in Solomon's governed path")


def main():
    readiness()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError:
            emit("dimos.error", reason="bad_command")
            continue
        op = cmd.get("op")
        if op == "discover":
            discover()
        elif op == "readiness":
            readiness()
        elif op == "shutdown":
            break
        else:
            emit("dimos.error", reason="unknown_op", detail=str(op))
    return 0


if __name__ == "__main__":
    sys.exit(main())

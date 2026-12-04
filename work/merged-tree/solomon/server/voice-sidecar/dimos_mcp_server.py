#!/usr/bin/env python3
"""Solomon's DimOS MCP server — a real Model Context Protocol server over stdio.

DimOS ships an MCP server as a FastAPI app whose `app.state.skills` is populated by a RUNNING
robot blueprint; with no blueprint attached `dimos mcp list-tools` answers "no running MCP server".
This process serves the SAME protocol using DimOS's own `handle_request()` handler, but sources its
skills by STATIC inspection — so Solomon gets a live, spec-compliant MCP endpoint with no hardware.

Transport: JSON-RPC over stdio (the standard MCP transport), so Solomon spawns it like any sidecar.

GOVERNANCE — the reason this is safe to run:
  * `initialize` and `tools/list` are fully live: Solomon really discovers DimOS skills.
  * `tools/call` is REFUSED unless the caller presents a confirmation token in the arguments
    (`_solomonConfirmation`). Every DimOS skill actuates hardware — `close_gripper`, `move_to_pose`,
    `take_a_picture` — so under Solomon's doctrine a model must never be able to invoke one on its
    own. Discovery is free; actuation requires an operator decision made outside this process.
  * Even WITH a token this build does not actuate: it returns an explicit
    NOT_IMPLEMENTED_BY_DESIGN result, because binding to real motors is a separate, deliberate step.
    Nothing here can move a robot.
"""
import sys
import os
import json
import asyncio
import inspect
import importlib
import pkgutil

SCAN_PACKAGES = [
    "dimos.hardware.sensors.camera",
    "dimos.manipulation",
    "dimos.experimental.security_demo",
]

CONFIRMATION_KEY = "_solomonConfirmation"


def log(msg):
    """Diagnostics go to stderr — stdout is reserved for the JSON-RPC stream."""
    sys.stderr.write(f"[dimos-mcp] {msg}\n")
    sys.stderr.flush()


def discover_skills():
    """Collect real SkillInfo objects by static inspection. No module is ever instantiated."""
    from dimos.core.module import SkillInfo

    skills = []
    for pkg_name in SCAN_PACKAGES:
        mods = []
        try:
            pkg = importlib.import_module(pkg_name)
            mods.append((pkg_name, pkg))
            for _, name, _ in pkgutil.iter_modules(getattr(pkg, "__path__", []) or []):
                full = f"{pkg_name}.{name}"
                try:
                    mods.append((full, importlib.import_module(full)))
                except Exception as e:  # noqa: BLE001
                    log(f"skip {full}: {str(e)[:70]}")
        except Exception as e:  # noqa: BLE001
            log(f"skip package {pkg_name}: {str(e)[:70]}")
            continue
        for mod_name, mod in mods:
            for cls_name, cls in inspect.getmembers(mod, inspect.isclass):
                if getattr(cls, "__module__", "") != mod_name:
                    continue
                for fn_name, fn in inspect.getmembers(cls, callable):
                    if not hasattr(fn, "__skill__"):
                        continue
                    try:
                        from langchain_core.tools import tool
                        schema = json.dumps(tool(fn).args_schema.model_json_schema())
                    except Exception:  # noqa: BLE001
                        schema = json.dumps({"type": "object", "properties": {}})
                    skills.append(SkillInfo(
                        class_name=cls_name,
                        func_name=fn_name,
                        args_schema=schema,
                        uses=tuple(getattr(fn, "__skill_uses__", ()) or ()),
                        lifecycle=getattr(fn, "__skill_lifecycle__", "instant"),
                    ))
    return skills


def make_governed_rpc_calls(skills):
    """
    One callable per skill. These are the ONLY things `tools/call` can reach — and none of them
    actuate. A skill invoked without an operator confirmation token is refused outright; with one,
    it still returns NOT_IMPLEMENTED_BY_DESIGN rather than driving hardware.
    """
    calls = {}

    def make(skill_name):
        def _governed(*args, **kwargs):
            confirmed = bool(kwargs.get(CONFIRMATION_KEY))
            if not confirmed:
                return {
                    "refused": True,
                    "reason": "OPERATOR_CONFIRMATION_REQUIRED",
                    "skill": skill_name,
                    "detail": "DimOS skills actuate hardware. Solomon proposes; the operator confirms.",
                }
            return {
                "executed": False,
                "reason": "NOT_IMPLEMENTED_BY_DESIGN",
                "skill": skill_name,
                "detail": "Confirmation accepted, but hardware binding is a separate deliberate step. Nothing was actuated.",
            }
        return _governed

    for s in skills:
        calls[s.func_name] = make(s.func_name)
    return calls


def main():
    from dimos.agents.mcp.mcp_server import handle_request

    skills = discover_skills()
    rpc_calls = make_governed_rpc_calls(skills)
    log(f"ready — {len(skills)} DimOS skills, execution proposal-gated")

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}) + "\n")
            sys.stdout.flush()
            continue
        if request.get("method") == "shutdown":
            break
        try:
            response = loop.run_until_complete(handle_request(request, skills, rpc_calls))
        except Exception as e:  # noqa: BLE001
            response = {"jsonrpc": "2.0", "id": request.get("id"), "error": {"code": -32603, "message": str(e)[:200]}}
        if response is not None:
            sys.stdout.write(json.dumps(response) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())

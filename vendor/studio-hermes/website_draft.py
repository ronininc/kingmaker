"""One approved website draft, local and tool-disabled."""
import hashlib, json, os, re, site, sys
from pathlib import Path

def extract(result, model):
    rows=result.get("results")
    if not isinstance(rows,list) or len(rows)!=1:
        raise ValueError("expected exactly one Hermes child")
    row=rows[0]
    if (row.get("task_index")!=0 or row.get("status")!="completed" or
        row.get("model")!=model or row.get("exit_reason")!="completed" or
        row.get("truncated") is not False or row.get("tool_trace")!=[] or
        type(row.get("api_calls")) is not int or row["api_calls"]!=1 or
        type(row.get("tokens",{}).get("output")) is not int or row["tokens"]["output"]<1):
        raise ValueError("Hermes execution evidence mismatch")
    value=json.loads(row["summary"])
    if not isinstance(value, dict) or set(value)!={"value"} or not isinstance(value["value"], str) or not 1 <= len(value["value"]) <= 12000:
        raise ValueError("invalid website draft")
    return value["value"]

def main(path):
    site.addsitedir(os.environ["HERMES_BUNDLED_SITE"])
    from run_agent import AIAgent
    from agent.subagents.spawn import delegate_task, _get_max_spawn_depth, _get_orchestrator_enabled
    from agent.subagents.toolsets import _resolve_child_toolsets
    request=json.loads((path/"request.json").read_text())
    model="qwen3:4b"
    if (set(request)!={"scope","id","orderId","approval","text","requestHash"} or request["scope"]!="website-draft-only"
        or not isinstance(request["id"],str) or not re.fullmatch(r"kmh_[0-9a-f]{40}",request["id"])
        or not isinstance(request["orderId"],str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", request["orderId"])
        or not isinstance(request["text"],str) or not 1 <= len(request["text"]) <= 4000
        or request["requestHash"]!=hashlib.sha256(request["text"].encode()).hexdigest()):
        raise ValueError("invalid owner-issued website request")
    brief=request["text"]
    import httpx
    from openai import OpenAI
    from providers import ProviderProfile, get_provider_profile, register_provider
    endpoint="http://studio-witness.invalid/v1"
    class StudioWebsiteProvider(ProviderProfile):
        def create_client(self, **kwargs):
            if str(kwargs.get("base_url","")).rstrip("/") != endpoint:
                raise ValueError("unexpected Studio witness endpoint")
            transport=httpx.HTTPTransport(uds=os.environ["STUDIO_PROVIDER_SOCKET"], retries=0)
            return OpenAI(base_url=endpoint, api_key="local-only-placeholder", max_retries=0,
                http_client=httpx.Client(transport=transport, trust_env=False, follow_redirects=False),
                default_headers={"x-studio-job":request["id"],"x-studio-order":request["orderId"],
                    "x-studio-approval":json.dumps(request["approval"],separators=(",",":"))}, timeout=29.0)
    profile=StudioWebsiteProvider(name="studio-website", base_url=endpoint, supports_streaming=False,
        supports_health_check=False, supports_model_listing=False, strict_client=True)
    register_provider(profile)
    if get_provider_profile(profile.name) is not profile:
        raise RuntimeError("Studio witness provider registration failed")
    agent=AIAgent(base_url=endpoint,api_key="local-only-placeholder",
        provider=profile.name,api_mode="chat_completions",model=model,enabled_toolsets=[],
        max_iterations=1,max_tokens=2048,request_overrides={"extra_body":{"reasoning_effort":"none","think":False}},
        quiet_mode=True,skip_context_files=True,skip_memory=True,skip_background_review=True,
        run_budget_seconds=35,fallback_model=None,cwd=str(path/"work"),
        ephemeral_system_prompt="Draft a benign website from the brief. Return draft source as text in the JSON value field. No tools, publishing, external actions, credentials, or filesystem instructions.")
    if (agent.tools or agent.valid_tool_names or _get_orchestrator_enabled() or _get_max_spawn_depth()!=1 or
        _resolve_child_toolsets(agent, [], "leaf")[0]):
        raise RuntimeError("unexpected delegation configuration or tools")
    if sys.argv[2:] == ["--preflight-only"]:
        print("Hermes native parent initialized; one tool-free leaf; no delegation or model call")
        return
    if sys.argv[2:]:
        raise ValueError("unexpected arguments")
    schema={"type":"object","properties":{"value":{"type":"string"}},"required":["value"],"additionalProperties":False}
    payload=delegate_task(tasks=[{"goal":brief,"context":"Return draft source text only; it will undergo independent review. Do not execute it.","toolsets":[]}],
        parent_agent=agent,background=False,output_schema=schema)
    result=json.loads(payload)
    draft=extract(result,model)
    proof={"id":request["id"],"requestHash":request["requestHash"],"model":model,"native":result,"outputSha256":hashlib.sha256(draft.encode()).hexdigest()}
    with (path/"hermes-result.json").open("x") as f:
        json.dump(proof,f,sort_keys=True)

if __name__=="__main__":
    main(Path(sys.argv[1]))

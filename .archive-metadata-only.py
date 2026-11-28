import hashlib,json,sys,tarfile
matches={
  "kingmaker-runtime/solomon-build.json",
  "voice-runtime/manifest.json",
  "guardrails-runtime/runtime-manifest.json",
  "guardrails-runtime/solomon-guardrails",
  "guardrails-config/policy-manifest.json",
  "agent-runtime/goose",
  "knowledge-runtime/northstar-tools-manifest.json",
  "playwright-browsers/solomon-runtime-manifest.json",
}
base="Kingmaker.app/Contents/Resources/"
fields={"buildId","gitCommit","sourceCommit","commit","sourceRevision","sourceRef","version","runtime","nemoVersion","upstreamSha","executableSha256","installedAt","platform","playwrightVersion","builtOn","schemaVersion","detectorVersion","policyVersion"}
seen={}
with tarfile.open(fileobj=sys.stdin.buffer,mode="r|gz",bufsize=256*1024) as archive:
    for m in archive:
        name=m.name.removeprefix("./")
        if not m.isfile() or not name.startswith(base):
             continue
        rel=name.removeprefix(base)
        if rel not in matches: continue
        if rel in {"agent-runtime/goose","guardrails-runtime/solomon-guardrails"}:
             seen[rel]={"size":m.size,"sha256":hashlib.file_digest(archive.extractfile(m),"sha256").hexdigest()}
        elif m.size<128*1024:
             data=json.load(archive.extractfile(m))
             seen[rel]={k:v for k,v in data.items() if k in fields and isinstance(v,(str,int,float,bool,type(None)))}
        if set(seen)==matches: break
# Consume the balance so the caller sees a successful archive read, not a broken pipe.
while sys.stdin.buffer.read(256*1024): pass
print(json.dumps({"inspected":seen,"notSeen":sorted(matches-set(seen))},indent=2))

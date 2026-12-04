"""Real local speech and image-to-mesh probes; artifacts only, no Solomon packaging."""
import hashlib, json, os, pathlib, signal, subprocess, time, wave, array
ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT/'.test-runtime/section2-20260913'
OUT.mkdir(parents=True,exist_ok=True)
results=[]
def run(name,args,timeout,env=None,input=None):
    at=time.monotonic()
    with (OUT/(name+'.stderr.log')).open('w') as err:
        p=subprocess.Popen([str(x) for x in args],cwd=ROOT,env=env,stdin=subprocess.PIPE,
                           stdout=subprocess.PIPE,stderr=err,text=True,start_new_session=True)
        try:body,_=p.communicate(input,timeout=timeout);code=p.returncode;status='PASS' if code==0 else 'FAIL'
        except subprocess.TimeoutExpired:
            os.killpg(p.pid,signal.SIGKILL);body,_=p.communicate();code=None;status='TIMEOUT'
    (OUT/(name+'.log')).write_text(body)
    row=dict(name=name,status=status,exitCode=code,elapsedSeconds=round(time.monotonic()-at,2),command=[str(x) for x in args])
    results.append(row);save();return row,body
def save(): (OUT/'media.json').write_text(json.dumps(dict(scope='Local engine probes. No microphone, playback, general scene quality, or physical fabrication claim.',results=results),indent=2))
voice=OUT/'kokoro-proof.wav'
env=dict(os.environ,SOLOMON_KOKORO_ONNX_MODEL=str(ROOT/'desktop/build/voice-runtime/models/tts/kokoro-v1.0.onnx'),
         SOLOMON_KOKORO_ONNX_VOICES=str(ROOT/'desktop/build/voice-runtime/models/tts/voices-v1.0.bin'))
r,body=run('kokoro-real',[ROOT/'desktop/build/voice-runtime/tts/solomon-kokoro-tts/solomon-kokoro-tts'],120,env,
    json.dumps(dict(op='synthesize',text='The engine proof is recorded. The remaining work is still open.',out=str(voice)))+'\n'+json.dumps(dict(op='shutdown'))+'\n')
if r['status']=='PASS':
    try:
        with wave.open(str(voice),'rb') as w:
            samples=array.array('h',w.readframes(w.getnframes()))
            assert w.getsampwidth()==2 and w.getnframes()>0 and any(samples)
            r.update(artifact=str(voice),sampleRate=w.getframerate(),durationSeconds=w.getnframes()/w.getframerate(),sha256=hashlib.sha256(voice.read_bytes()).hexdigest())
    except Exception as e:r.update(status='FAIL',reason=str(e))
save();print('kokoro-real',r['status'],flush=True)
mesh=OUT/'triposr-chair.glb'
source=ROOT/'server/voice-sidecar/vendor/TripoSR/examples/chair.png'
env=dict(os.environ,HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1')
r,body=run('triposr-real',[ROOT/'server/voice-sidecar/.venv-3d/bin/python',ROOT/'server/voice-sidecar/triposr_worker.py',
    '--image',source,'--model-root',ROOT/'server/voice-sidecar/models/triposr','--output',mesh,'--mc-resolution','128'],240,env)
r['inputSha256']=hashlib.sha256(source.read_bytes()).hexdigest()
if r['status']=='PASS':
    try:
        receipt=json.loads(body.strip().splitlines()[-1]);assert receipt['ok'] and mesh.stat().st_size>0
        check=subprocess.run([str(ROOT/'server/voice-sidecar/.venv-3d/bin/python'),'-c',
            'import trimesh,json,sys; s=trimesh.load(sys.argv[1]); g=list(s.geometry.values()) if isinstance(s,trimesh.Scene) else [s]; print(json.dumps({"meshes":len(g),"vertices":sum(len(m.vertices) for m in g),"faces":sum(len(m.faces) for m in g)}))',str(mesh)],capture_output=True,text=True,timeout=60,env=env)
        assert check.returncode==0,check.stderr[-300:]
        geometry=json.loads(check.stdout);assert geometry['vertices']>0 and geometry['faces']>0
        r.update(artifact=str(mesh),geometry=geometry,sha256=hashlib.sha256(mesh.read_bytes()).hexdigest(),receipt=receipt)
    except Exception as e:r.update(status='FAIL',reason=str(e))
save();print('triposr-real',r['status'],flush=True)

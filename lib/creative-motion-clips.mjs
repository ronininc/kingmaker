// Original fictional motion primitives. No source media, choreography, input hooks or network.
const stop=code=>{throw Error('CREATIVE_MOTION_'+code);};
const pi=Math.PI;
const R=(x,y,a)=>[x*Math.cos(a)-y*Math.sin(a),x*Math.sin(a)+y*Math.cos(a)];
const lerp=(a,b,t)=>a+(b-a)*t;
const ease=t=>t*t*(3-2*t);
const feet={left:[-.18,0,.075],right:[.18,0,.075]};
const defaultRoot=[0,0,0];
const blendFrames=4; // compatible stand holds; planted foot positions are never crossfaded.
export const CREATIVE_MOTION_CATALOG=Object.freeze([
 {id:'neutral-idle-v1',frames:36,yaw:0,forward:0,style:'breathing-neutral'},
 {id:'neutral-step-v1',frames:42,yaw:0,forward:.52,style:'casual-two-step'},
 {id:'neutral-turn-v1',frames:42,yaw:pi/4,forward:0,style:'45-degree-walking-turn'},
].map(x=>Object.freeze({...x,fps:24,entryPose:'balanced-stand-v1',exitPose:'balanced-stand-v1',
 blend:Object.freeze({kind:'stand-hold-no-overlap',frames:blendFrames})})));
const byId=new Map(CREATIVE_MOTION_CATALOG.map(x=>[x.id,x]));
const controls=new Set(['Action1','Action2','Action3','Action4','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','KeyA','KeyD','KeyS','KeyW','Space']);
const own=(x)=>x&&Object.getPrototypeOf(x)===Object.prototype;
const w=(root,yaw,p)=>{const [x,y]=R(p[0],p[1],yaw);return [root[0]+x,root[1]+y,root[2]+p[2]];};
function sample(clip,f){
 const t=f/(clip.frames-1),u=ease(t),swing=clip.yaw!==0||clip.forward!==0;
 const root=[0,clip.forward*u,0],yaw=clip.yaw*u;
 const left={},right={};
 for(const [side,out,start,end] of [['left',left,.08,.44],['right',right,.53,.91]]){
  const n=Math.min(1,Math.max(0,(t-start)/(end-start)));
  const a=feet[side],b=w([0,clip.forward,0],clip.yaw,a);
  const lift=swing&&n>0&&n<1?.075*Math.sin(pi*n)**2:0,v=swing?ease(n):0;
  out.position=[lerp(a[0],b[0],v),lerp(a[1],b[1],v),a[2]+lift];
  out.heading=clip.yaw*v;out.planted=!swing||n===0||n===1;
 }
 const amount=Math.sin(pi*t)**2;
 return {root,yaw,feet:{left,right},pelvisZ:.89+(swing?.013:.008)*amount,
  shoulderYaw:swing?.10*Math.sin(2*pi*t)*amount:.016*amount,headYaw:clip.yaw===0?0:.14*Math.sin(pi*t)*amount,
  armSwing:swing?.15*Math.sin(2*pi*t)*amount:0};
}
function world(local,root,yaw){
 const f={...local,root:w(root,yaw,local.root),yaw:yaw+local.yaw,feet:{}};
 for(const side of ['left','right']){const p=local.feet[side];f.feet[side]={position:w(root,yaw,p.position),heading:yaw+p.heading,planted:p.planted};}
 return f;
}
export function verifyCreativeMotion(samples){
 if(!Array.isArray(samples)||samples.length<2||samples.length>1600)stop('SAMPLE_BUDGET');
 const warnings=[];let maxPositionChange=0,maxPlantedSlide=0;
 const dist=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
 const scalar=(a,b)=>Math.abs(a-b);
 for(let i=1;i<samples.length;i++){
  const a=samples[i-1],b=samples[i];const rootChange=dist(a.root,b.root);
  let peakFoot=0;
  for(const side of ['left','right']){
   const x=a.feet[side],y=b.feet[side],delta=dist(x.position,y.position);peakFoot=Math.max(peakFoot,delta);
   if(x.planted&&y.planted)maxPlantedSlide=Math.max(maxPlantedSlide,delta);
   if(x.planted&&y.planted&&delta>1e-5)warnings.push({frame:i,check:'planted-foot-slide',side});
  }
  maxPositionChange=Math.max(maxPositionChange,rootChange,peakFoot);
  if(rootChange>.045||peakFoot>.085||scalar(a.yaw,b.yaw)>.075)warnings.push({frame:i,check:'pose-jump'});
  if(b.join&&[rootChange,peakFoot,scalar(a.yaw,b.yaw),scalar(a.pelvisZ,b.pelvisZ),
    scalar(a.shoulderYaw,b.shoulderYaw),scalar(a.headYaw,b.headYaw),scalar(a.armSwing,b.armSwing)].some(v=>v>1e-5))
   warnings.push({frame:i,check:'entry-exit-mismatch'});
 }
 return {schema:'kingmaker.creative-motion-continuity/1',frames:samples.length,
  maxRootOrFootFrameDelta:maxPositionChange,maxPlantedSlide,warnings,authoredPoseContinuity:warnings.length===0,
  qualityCertified:false};
}
export function compileCreativeMotion(request){
 if(!own(request)||Object.keys(request).sort().join(',')!=='bindings,sequence'||
    !own(request.bindings)||!Object.keys(request.bindings).length||Object.keys(request.bindings).length>12||
    Object.entries(request.bindings).some(([k,v])=>!controls.has(k)||!byId.has(v))||
    !Array.isArray(request.sequence)||!request.sequence.length||request.sequence.length>28||
    request.sequence.some(k=>!controls.has(k)||!Object.hasOwn(request.bindings,k)))
   stop('EXPLICIT_CONTROL_BINDINGS_REQUIRED');
 const samples=[],events=[];let root=defaultRoot,yaw=0;
 for(const control of request.sequence){
  const clip=byId.get(request.bindings[control]),start=samples.length;
  for(let f=0;f<clip.frames;f++)samples.push({...world(sample(clip,f),root,yaw),...(f===0?{join:true}:{})});
  const last=samples.at(-1);
  for(let i=0;i<blendFrames;i++)samples.push({...last,join:false});
  root=last.root;yaw=last.yaw;
  events.push({control,clipId:clip.id,startFrame:start+1,endFrame:start+clip.frames,blendFrames,rootAtExit:root,yawAtExit:yaw});
 }
 const continuity=verifyCreativeMotion(samples);
 if(!continuity.authoredPoseContinuity)stop('CONTINUITY_REFUSED');
 const clipSamples=Object.fromEntries(CREATIVE_MOTION_CATALOG.map(clip=>[clip.id,Array.from({length:clip.frames},(_,i)=>sample(clip,i))]));
 return {schema:'kingmaker.creative-motion-plan/1',fps:24,bindings:{...request.bindings},
  eventSequence:[...request.sequence],events,clips:CREATIVE_MOTION_CATALOG,clipSamples,samples,continuity,
  syntheticOriginal:true,anatomicalQualityProven:false,virtualControlsOnly:true};
}

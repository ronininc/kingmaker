// SCENE PREVIEW SURFACE — where the decisions get made, for free.
//
// This is the cheap half of the compute argument. It emits a self-contained page
// that renders the scene with WebGL and wires every declared parameter to a live
// control. Moving the camera updates a uniform and redraws one frame on the GPU;
// it does not spawn a renderer, compile a shader graph, or write a file.
//
// That is the whole point: eight rounds of notes cost eight GPU frames here
// instead of eight full renders, and the operator sees the change while they are
// still talking about it.
//
// ── WHY THIS COULD NOT HAVE WORKED BEFORE ────────────────────────────────────
//
// The capture lane passed --disable-gpu, which does not pick a slower renderer —
// it removes WebGL2 entirely. This surface would have rendered a blank rectangle
// with no error. That flag had to go first, which is why it did.
//
// ── SELF-CONTAINED, DELIBERATELY ─────────────────────────────────────────────
//
// No CDN, no three.js, no external font. The matrix maths and the shaders are
// here because a preview that needs the network is not a preview an offline-first
// runtime can promise. It is roughly 200 lines of GLSL and linear algebra, which
// is cheaper than the dependency.
//
// ── WHAT IT IS NOT ───────────────────────────────────────────────────────────
//
// It is a PREVIEW: real-time lambert-plus-rim shading with height fog. It is for
// deciding framing, light level, colour and surface — the decisions that
// otherwise cost a render each. It is not the final image and never claims to be;
// the page says so on its face, because a preview mistaken for a final render is
// how someone ships the wrong thing.

import type { SceneSpec, ControlSurface } from './media-production-orchestrator.js';

/** Surfaces the preview knows how to shade, matched to the spec's options. */
const SURFACE_LOOK: Record<string, { albedo: [number, number, number]; gloss: number }> = {
  'wet asphalt': { albedo: [0.09, 0.10, 0.12], gloss: 0.85 },
  'dry concrete': { albedo: [0.42, 0.42, 0.40], gloss: 0.12 },
  cobblestone: { albedo: [0.28, 0.26, 0.25], gloss: 0.30 },
  snow: { albedo: [0.86, 0.89, 0.94], gloss: 0.22 },
  sand: { albedo: [0.72, 0.62, 0.44], gloss: 0.08 },
  grass: { albedo: [0.20, 0.36, 0.16], gloss: 0.05 },
};

function paramValue(spec: SceneSpec, id: string, fallback: number | string): number | string {
  return spec.parameters.find((p) => p.id === id)?.value ?? fallback;
}

function escapeHtml(text: string): string {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/**
 * Emit the preview page. Every control is derived from the surface Fabrication
 * built, so a parameter that was withdrawn during negotiation cannot appear here
 * — the operator is never offered a knob the renderer will ignore.
 */
export function renderPreviewSurface(spec: SceneSpec, surface: ControlSurface): string {
  const initial = {
    camera_distance: Number(paramValue(spec, 'camera_distance', 11)),
    camera_height: Number(paramValue(spec, 'camera_height', 1.7)),
    key_intensity: Number(paramValue(spec, 'key_intensity', 1200)),
    rim_colour: String(paramValue(spec, 'rim_colour', '#cbd5e1')),
    surface: String(paramValue(spec, 'surface', 'dry concrete')),
    fog: Number(paramValue(spec, 'fog', 0.15)),
    wetness: Number(paramValue(spec, 'wetness', 0)),
  };

  const controlMarkup = surface.controls.map((c) => {
    const id = escapeHtml(c.parameterId);
    const label = escapeHtml(c.label);
    const live = c.liveAdjustable
      ? '<em class="live">live</em>'
      : '<em class="rebuild">needs rebuild</em>';
    if (c.kind === 'NUMBER') {
      return `<label data-for="${id}"><span>${label} ${live}</span>
        <input type="range" id="c-${id}" min="${c.bounds.min}" max="${c.bounds.max}" step="${c.bounds.step ?? 0.01}" value="${c.value}">
        <output id="o-${id}">${c.value}</output></label>`;
    }
    if (c.kind === 'COLOR') {
      return `<label data-for="${id}"><span>${label} ${live}</span>
        <input type="color" id="c-${id}" value="${escapeHtml(String(c.value))}"></label>`;
    }
    if (c.kind === 'CHOICE') {
      const opts = (c.bounds.options ?? []).map((o) => `<option value="${escapeHtml(o)}"${o === c.value ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('');
      return `<label data-for="${id}"><span>${label} ${live}</span>
        <select id="c-${id}">${opts}</select></label>`;
    }
    return `<label data-for="${id}"><span>${label} ${live}</span>
      <input type="text" id="c-${id}" value="${escapeHtml(String(c.value))}" maxlength="${c.bounds.maxLength ?? 200}"></label>`;
  }).join('\n');

  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(spec.title)} — preview</title><style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{background:#06090d;color:#cfe6f2;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;display:flex;height:100vh;overflow:hidden}
  #stage{flex:1;position:relative;min-width:0}
  canvas{width:100%;height:100%;display:block}
  #banner{position:absolute;top:12px;left:12px;background:rgba(4,12,20,.82);border:1px solid rgba(75,184,216,.3);
    padding:8px 12px;border-radius:6px;font-size:12px;color:#7fb8d0;letter-spacing:.04em}
  #panel{width:300px;background:#0a141d;border-left:1px solid rgba(75,184,216,.2);padding:20px;overflow-y:auto;flex-shrink:0}
  h1{font-size:17px;font-weight:600;margin-bottom:4px;color:#e6f6ff}
  .logline{font-size:12px;color:#6f93a8;margin-bottom:20px;line-height:1.45}
  label{display:block;margin-bottom:16px}
  label span{display:block;font-size:12px;color:#8fbcd4;margin-bottom:6px}
  em{font-style:normal;font-size:10px;padding:1px 5px;border-radius:3px;letter-spacing:.05em}
  .live{background:rgba(34,197,94,.16);color:#4ade80}
  .rebuild{background:rgba(251,146,60,.16);color:#fb923c}
  input[type=range]{width:100%;accent-color:#38bdf8}
  input[type=color]{width:100%;height:30px;border:none;background:none;cursor:pointer}
  select,input[type=text]{width:100%;background:#0d1a24;border:1px solid rgba(75,184,216,.28);color:#cfe6f2;padding:6px;border-radius:4px}
  output{float:right;font-size:11px;color:#4bb8d8;font-variant-numeric:tabular-nums;margin-top:-22px}
  #cost{margin-top:20px;padding-top:14px;border-top:1px solid rgba(75,184,216,.2);font-size:11px;color:#6f93a8;line-height:1.5}
  #cost b{color:#4ade80}
  #err{position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:40px;text-align:center;color:#f87171;font-size:13px;line-height:1.6}
</style></head><body>
<div id="stage"><canvas id="gl"></canvas>
  <div id="banner">PREVIEW — for framing, light and surface decisions. Not the final render.</div>
  <div id="err"></div>
</div>
<div id="panel">
  <h1>${escapeHtml(spec.title)}</h1>
  <p class="logline">${escapeHtml(spec.logline)}</p>
  ${controlMarkup}
  <div id="cost">Adjustments this session: <b id="n">0</b><br>Renders spent: <b>0</b><br>
  On a one-render-per-change path this would have cost <b id="w">0</b>.</div>
</div>
<script>
const SURFACE_LOOK = ${JSON.stringify(SURFACE_LOOK)};
const state = ${JSON.stringify(initial)};
const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl2', { antialias: true });
// The status is published as a data attribute, not just as visible text. Text
// alone is unreadable to an automated check — the same words appear in this
// script's own source, so a DOM dump cannot tell a fired error from a literal.
document.body.dataset.glStatus = gl ? 'pending' : 'no-webgl2';
if (!gl) {
  // Say it plainly rather than showing a black rectangle. A blank preview that
  // looks like a very dark scene is exactly how this fails silently.
  const e = document.getElementById('err');
  e.style.display = 'flex';
  e.textContent = 'This preview could not obtain a WebGL2 context and cannot draw. In a headless capture the usual cause is --disable-gpu, which removes WebGL2 entirely.';
}

// ── minimal linear algebra, so the page needs nothing from the network ──
function perspective(fovy, aspect, near, far){const f=1/Math.tan(fovy/2),n=1/(near-far);
  return new Float32Array([f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)*n,-1, 0,0,2*far*near*n,0]);}
function normalize(v){const l=Math.hypot(v[0],v[1],v[2])||1;return [v[0]/l,v[1]/l,v[2]/l];}
function cross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
function sub(a,b){return [a[0]-b[0],a[1]-b[1],a[2]-b[2]];}
function dot(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}
function lookAt(eye,center,up){const z=normalize(sub(eye,center)),x=normalize(cross(up,z)),y=cross(z,x);
  return new Float32Array([x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0,
    -dot(x,eye),-dot(y,eye),-dot(z,eye),1]);}

const VS = \`#version 300 es
in vec3 aPos; in vec3 aNormal; in vec3 aAlbedo;
uniform mat4 uProj, uView;
out vec3 vNormal, vWorld, vAlbedo;
void main(){ vNormal=aNormal; vWorld=aPos; vAlbedo=aAlbedo;
  gl_Position = uProj * uView * vec4(aPos,1.0); }\`;

const FS = \`#version 300 es
precision highp float;
in vec3 vNormal, vWorld, vAlbedo;
uniform vec3 uKeyDir, uRimColour, uEye;
uniform float uKeyIntensity, uGloss, uFog;
out vec4 outColour;
void main(){
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uEye - vWorld);
  float key = max(dot(N, normalize(uKeyDir)), 0.0);
  // Intensity is authored on the same 0-5000 scale the spec declares, so the
  // slider maps to something the operator can reason about.
  float lit = key * (uKeyIntensity / 1600.0);
  vec3 base = vAlbedo * (0.06 + lit);
  // Rim term: what makes the colour choice legible at a glance.
  float rim = pow(1.0 - max(dot(N, V), 0.0), 2.5);
  base += uRimColour * rim * (0.35 + uGloss * 0.9);
  // Specular-ish highlight so gloss reads differently between wet and dry.
  vec3 H = normalize(normalize(uKeyDir) + V);
  base += uRimColour * pow(max(dot(N,H),0.0), 16.0+uGloss*90.0) * uGloss * (uKeyIntensity/2400.0);
  float d = length(uEye - vWorld);
  base = mix(base, vec3(0.02,0.03,0.05), clamp(1.0-exp(-d*uFog*0.05), 0.0, 1.0));
  outColour = vec4(pow(base, vec3(1.0/2.2)), 1.0);  // gamma
}\`;

function compile(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }

let program, vao, vertexCount = 0, uni = {};
if (gl) {
  program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  for (const n of ['uProj','uView','uKeyDir','uRimColour','uEye','uKeyIntensity','uGloss','uFog'])
    uni[n] = gl.getUniformLocation(program, n);
  gl.enable(gl.DEPTH_TEST);
  buildGeometry();
}

// ── geometry: a ground plane and blocking that reads as a scene ──
function pushBox(out, cx,cy,cz, sx,sy,sz, albedo){
  const x0=cx-sx/2,x1=cx+sx/2,y0=cy,y1=cy+sy,z0=cz-sz/2,z1=cz+sz/2;
  const faces=[
    [[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1],[0,1,0]],   // top
    [[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1],[0,0,1]],   // front
    [[x1,y0,z0],[x0,y0,z0],[x0,y1,z0],[x1,y1,z0],[0,0,-1]],  // back
    [[x0,y0,z0],[x0,y0,z1],[x0,y1,z1],[x0,y1,z0],[-1,0,0]],  // left
    [[x1,y0,z1],[x1,y0,z0],[x1,y1,z0],[x1,y1,z1],[1,0,0]],   // right
  ];
  for(const f of faces){ const n=f[4];
    for(const i of [0,1,2, 0,2,3]){ const v=f[i];
      out.push(v[0],v[1],v[2], n[0],n[1],n[2], albedo[0],albedo[1],albedo[2]); } }
}

function buildGeometry(){
  const look = SURFACE_LOOK[state.surface] || SURFACE_LOOK['dry concrete'];
  const data = [];
  // ground — darkened by wetness, matching the render lane
  const G = 90, w = state.wetness, a = look.albedo.map(v => v*(1-0.55*w));
  for (const [px,py,pz,nx,ny,nz] of [[-G,0,-G,0,1,0],[G,0,-G,0,1,0],[G,0,G,0,1,0],[-G,0,-G,0,1,0],[G,0,G,0,1,0],[-G,0,G,0,1,0]])
    data.push(px,py,pz, nx,ny,nz, a[0],a[1],a[2]);
  // subject + blocking. Deterministic placement: the same spec always yields the
  // same preview, so a change on screen is always a change the operator made.
  pushBox(data, 0,0,0, 1.1,2.2,0.8, [0.30,0.31,0.34]);
  pushBox(data, -6.5,0,-5, 4,9,4,   [0.16,0.17,0.20]);
  pushBox(data,  7,0,-7,  5,13,5,   [0.13,0.14,0.17]);
  pushBox(data, -9,0,7,   3.5,6,3.5,[0.18,0.19,0.22]);
  pushBox(data,  9.5,0,6, 4,7.5,4,  [0.15,0.16,0.19]);

  const buf = gl.createBuffer();
  vao = vao || gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  const stride = 9*4;
  for (const [name, size, offset] of [['aPos',3,0],['aNormal',3,3*4],['aAlbedo',3,6*4]]) {
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
  }
  vertexCount = data.length / 9;
}

function hexToRgb(h){ const n=parseInt(h.replace('#',''),16);
  return [((n>>16)&255)/255, ((n>>8)&255)/255, (n&255)/255]; }

function draw(){
  if (!gl) return;
  const dpr = Math.min(window.devicePixelRatio||1, 2);
  const w = canvas.clientWidth*dpr|0, h = canvas.clientHeight*dpr|0;
  if (canvas.width!==w || canvas.height!==h){ canvas.width=w; canvas.height=h; }
  gl.viewport(0,0,w,h);
  gl.clearColor(0.02,0.03,0.05,1); gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);

  const eye = [state.camera_distance*0.35, state.camera_height, state.camera_distance];
  gl.uniformMatrix4fv(uni.uProj, false, perspective(50*Math.PI/180, w/Math.max(h,1), 0.1, 400));
  gl.uniformMatrix4fv(uni.uView, false, lookAt(eye, [0,1.1,0], [0,1,0]));
  gl.uniform3fv(uni.uEye, eye);
  gl.uniform3fv(uni.uKeyDir, [0.4,0.75,0.5]);
  gl.uniform3fv(uni.uRimColour, hexToRgb(state.rim_colour));
  gl.uniform1f(uni.uKeyIntensity, state.key_intensity);
  // Same wetness treatment as the Godot lane: darker and much glossier. If the
  // two disagreed the preview would stop being a preview.
  const look = SURFACE_LOOK[state.surface]||{gloss:0.2};
  gl.uniform1f(uni.uGloss, look.gloss + (1-look.gloss)*state.wetness);
  gl.uniform1f(uni.uFog, state.fog);
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
}

// ── controls: an adjustment is a uniform change and one frame, nothing more ──
let adjustments = 0;
function onAdjust(id, value, rebuild){
  state[id] = value;
  adjustments += 1;
  document.getElementById('n').textContent = adjustments;
  document.getElementById('w').textContent = adjustments + (adjustments===1?' render':' renders');
  if (rebuild) buildGeometry();
  draw();
  // Announced so a host page (or Solomon) can record the decision without
  // polling. This is the seam the orchestrator's adjustSession() consumes.
  window.dispatchEvent(new CustomEvent('scene-adjust', { detail: { parameterId: id, value } }));
}

for (const el of document.querySelectorAll('[data-for]')) {
  const id = el.getAttribute('data-for');
  const input = document.getElementById('c-'+id);
  if (!input) continue;
  const rebuild = el.querySelector('.rebuild') !== null;
  input.addEventListener('input', () => {
    const v = input.type === 'range' ? Number(input.value) : input.value;
    const out = document.getElementById('o-'+id);
    if (out) out.textContent = v;
    onAdjust(id, v, rebuild || id === 'surface');
  });
}

window.addEventListener('resize', draw);
draw();
// Only after a frame has actually been drawn. A shader that fails to compile
// throws above this line, so 'ok' means the whole GL path completed.
if (gl) document.body.dataset.glStatus = 'ok';
if (gl) document.body.dataset.glVertices = String(vertexCount);
</script></body></html>`;
}

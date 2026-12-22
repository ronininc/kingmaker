// Offline original procedural WebGL2 preview. No fetches or runtime installation.
export function buildCreativeArenaPreview(){
 return Buffer.from(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'"><title>Bright Chamber</title>
 <style>body{margin:0;background:#141a22;color:#edf1f5;font:16px system-ui}main{max-width:900px;margin:auto;padding:20px}canvas{width:100%;height:60vh;display:block}button{padding:12px;margin:8px}</style>
 <main><h1>Bright Chamber</h1><p>Original octagonal arena. Fictional static stand-ins. Camera controls only.</p><canvas id="stage" tabindex="0" aria-label="Octagonal chamber"></canvas><button id="left">Orbit left</button><button id="right">Orbit right</button><button id="zoom">Zoom</button><p id="status" role="status">Loading…</p></main>
 <script>
 const c=document.querySelector('canvas'),s=document.querySelector('#status'),g=c.getContext('webgl2');
 if(!g){s.textContent='WebGL2 is unavailable. The Blender plan is independent.';}else try{
 const v='#version 300 es\\n in vec3 p;in vec3 h;out vec3 shade;uniform vec3 view;uniform float aspect;void main(){float a=view.x;float x=p.x*cos(a)-p.z*sin(a);float z=p.x*sin(a)+p.z*cos(a);float y=p.y*cos(view.y)-z*sin(view.y);float d=9.-p.y*sin(view.y)-z*cos(view.y);gl_Position=vec4(x*view.z/aspect,(y-.30)*view.z,d*.98-.35,d);shade=h;}';
 const f='#version 300 es\\n precision highp float;in vec3 shade;out vec4 pixel;void main(){pixel=vec4(shade,1.0);}';
 const sh=(k,t)=>{const q=g.createShader(k);g.shaderSource(q,t);g.compileShader(q);if(!g.getShaderParameter(q,g.COMPILE_STATUS))throw Error('shader');return q;};const program=g.createProgram();g.attachShader(program,sh(g.VERTEX_SHADER,v));g.attachShader(program,sh(g.FRAGMENT_SHADER,f));g.linkProgram(program);if(!g.getProgramParameter(program,g.LINK_STATUS))throw Error('link');g.useProgram(program);
 const mesh=[], tri=(a,b,c,h)=>{for(const p of [a,b,c])mesh.push(...p,...h);};
 const face=(p,h)=>{tri(p[0],p[1],p[2],h);tri(p[0],p[2],p[3],h);};
 function box(x,z,w,d,height,h,y=0){const p=[[-1,0,-1],[1,0,-1],[1,0,1],[-1,0,1],[-1,1,-1],[1,1,-1],[1,1,1],[-1,1,1]].map(u=>[x+u[0]*w/2,y+u[1]*height,z+u[2]*d/2]);[[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]].forEach((a,i)=>face(a.map(j=>p[j]),h.map(v=>v*[.74,1,.82,.87,.8,.92][i])));}
 const R=3.5;const rim=Array.from({length:8},(_,i)=>[R*Math.cos(i*Math.PI/4),R*Math.sin(i*Math.PI/4)]);
 rim.forEach(([x,z],i)=>{const[u,w]=rim[(i+1)%8];tri([0,0,0],[x,0,z],[u,0,w],[.83,.88,.91]);face([[x,0,z],[u,0,w],[u,.22,w],[x,.22,z]],[.24,.34,.42]);box(x,z,.14,.14,.75,[.65,.72,.76]);});
 for(const x of [-1.1,1.1]){const h=x<0?[.14,.29,.53]:[.54,.20,.17];for(const sign of [-1,1]){box(x+.11*sign,0,.14,.19,.64,h);box(x+.26*sign,0,.10,.15,.45,h,.64);}box(x,0,.42,.26,.56,h,.62);box(x,0,.23,.22,.28,[.5,.54,.58],1.19);}
 const buf=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,buf);g.bufferData(g.ARRAY_BUFFER,new Float32Array(mesh),g.STATIC_DRAW);for(const [id,off] of [['p',0],['h',12]]){const l=g.getAttribLocation(program,id);g.enableVertexAttribArray(l);g.vertexAttribPointer(l,3,g.FLOAT,false,24,off);}
 const view=g.getUniformLocation(program,'view'),aspect=g.getUniformLocation(program,'aspect');let a=.68,e=.49,z=2.20;
 function draw(){c.width=Math.max(1,Math.min(1440,c.clientWidth));c.height=Math.max(1,Math.min(900,c.clientHeight));g.viewport(0,0,c.width,c.height);g.clearColor(.94,.97,.99,1);g.enable(g.DEPTH_TEST);g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT);g.uniform3f(view,a,e,z);g.uniform1f(aspect,c.width/c.height);g.drawArrays(g.TRIANGLES,0,mesh.length/6);c.dataset.frame=String(Number(c.dataset.frame||0)+1);s.textContent='Local preview ready. No network or gameplay.';}
 const controls={ArrowLeft:()=>a-=.14,ArrowRight:()=>a+=.14,ArrowUp:()=>e=Math.min(.85,e+.06),ArrowDown:()=>e=Math.max(.21,e-.06),'+':()=>z=z>2.80?1.98:z+.20};
 c.onkeydown=event=>{if(Object.hasOwn(controls,event.key)){controls[event.key]();draw();event.preventDefault();}};
 for(const[id,key] of [['left','ArrowLeft'],['right','ArrowRight'],['zoom','+']])document.getElementById(id).onclick=()=>{controls[key]();draw();};
 window.addEventListener('resize',draw);draw();
 }catch{s.textContent='Local renderer failed to draw this scene.';}
 </script></html>`);
}

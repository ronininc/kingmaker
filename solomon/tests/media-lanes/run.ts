// MEDIA LANES PROOF — image + video generation are REAL and HONEST.
//
// The two properties that matter on the doctrine (no-fake-PASS, kill the lying
// boilerplate):
//
// (A) HONEST FAIL-CLOSED: on a box with no ComfyUI / no weights (this 8GB machine),
//     both lanes return executed:false with a real reason + remediation, produce NO
//     file, and NEVER narrate a fake render. This is the anti-boilerplate guarantee.
//
// (B) REAL PAYLOAD: the workflow builders emit a well-formed ComfyUI API graph that
//     references the actual model and ends in a real save node — so the instant the
//     weights are provisioned on the upgraded box, this generates for real. We prove
//     the graph is real without needing the GPU.

import assert from 'node:assert/strict';
import { resolveImageCapability, runImageGeneration, buildDiffusionWorkflow, type ImageOutcome } from '../../server/src/runtime/media/image-generation.ts';
import { resolveVideoCapability, runVideoGeneration, buildVideoWorkflow, type VideoOutcome } from '../../server/src/runtime/media/video-generation.ts';

const FAKE = /\b(here (is|'s)|i (made|created|generated|rendered)|done|success)\b/i;

function assertHonestClosed(kind: string, out: ImageOutcome | VideoOutcome, path: string | null): void {
  assert.equal(out.executed, false, `${kind}: must not claim execution when the engine is off`);
  assert.equal(path, null, `${kind}: must not return a file path when nothing was produced`);
  assert.ok(out.spoken.length > 0, `${kind}: must say something`);
  assert.ok(/can'?t|not|off|missing|install|provision/i.test(out.spoken), `${kind}: the refusal must be honest and actionable, got: ${out.spoken}`);
  assert.ok(!FAKE.test(out.spoken), `${kind}: must NOT narrate a fake success, got: ${out.spoken}`);
  console.log(`PASS honest-closed (${kind}): ${out.state} — ${out.spoken.slice(0, 140)}`);
}

async function main(): Promise<void> {
  // (A) HONEST FAIL-CLOSED — image
  const imgCap = await resolveImageCapability();
  console.log(`image capability: ${imgCap.state} — ${imgCap.reason}`);
  const imgOut = await runImageGeneration({ subject: 'a matte-black Batman suit on a mannequin, studio lighting' });
  assertHonestClosed('image', imgOut, imgOut.imagePath);

  // (A) HONEST FAIL-CLOSED — video
  const vidCap = await resolveVideoCapability();
  console.log(`video capability: ${vidCap.state} — ${vidCap.reason}`);
  const vidOut = await runVideoGeneration({ subject: 'a cinematic dolly shot of that Batman suit turning under a spotlight' });
  assertHonestClosed('video', vidOut, vidOut.videoPath);

  // (B) REAL PAYLOAD — image graph is a genuine ComfyUI FLUX graph
  const g = buildDiffusionWorkflow({ subject: 'a red apple on a white table' }, '/nonexistent-models');
  const nodeTypes = Object.values(g).map((n: any) => n.class_type);
  assert.ok(nodeTypes.includes('KSampler'), 'image graph must sample');
  assert.ok(nodeTypes.includes('SaveImage'), 'image graph must save a real image');
  const promptNode = Object.values(g).find((n: any) => n.class_type === 'CLIPTextEncode') as any;
  assert.ok(String(promptNode.inputs.text).includes('red apple'), 'the prompt must carry the subject into the graph');
  console.log(`PASS real-payload (image): ${nodeTypes.length}-node FLUX graph → ${nodeTypes.join(' → ')}`);

  // (B) REAL PAYLOAD — video graph is a genuine ComfyUI LTX graph
  const v = buildVideoWorkflow({ subject: 'a wave crashing in slow motion' }, 'ltx-video-2b.safetensors');
  const vTypes = Object.values(v).map((n: any) => n.class_type);
  assert.ok(vTypes.includes('EmptyLTXVLatentVideo'), 'video graph must allocate a video latent');
  assert.ok(vTypes.some((t) => /Save/i.test(t)), 'video graph must save a real clip');
  const vPrompt = Object.values(v).find((n: any) => n.class_type === 'CLIPTextEncode') as any;
  assert.ok(String(vPrompt.inputs.text).includes('wave crashing'), 'the prompt must carry the subject into the video graph');
  console.log(`PASS real-payload (video): ${vTypes.length}-node LTX graph → ${vTypes.join(' → ')}`);

  console.log('\nMEDIA_LANES_PROOF: honest-closed PASS (image + video) + real-payload PASS (image + video).');
  console.log('Lanes are built and honest; they generate for real once ComfyUI + weights are provisioned on a GPU box.');
}

main().catch((error) => { console.error(error); process.exit(1); });

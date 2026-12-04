import assert from 'node:assert/strict';

async function main() {
  const {
    planModelImprovement,
    MODEL_IMPROVEMENT_METHODS,
    CUDA_GATE_REASON,
  } = await import('../../server/src/runtime/model-improvement-pipeline.js');

  // ── Catalog shape: exactly the three declared methods, stable order, correct CUDA flags ──────────
  assert.deepEqual(
    MODEL_IMPROVEMENT_METHODS.map((m) => m.id),
    ['mlx-finetune', 'unsloth-finetune', 'model-soup'],
    'catalog holds the three methods in declaration order',
  );
  const byId = new Map(MODEL_IMPROVEMENT_METHODS.map((m) => [m.id, m]));
  assert.equal(byId.get('mlx-finetune')?.requiresCuda, false, 'mlx does not require CUDA');
  assert.equal(byId.get('mlx-finetune')?.localRunnable, true, 'mlx is runnable locally now');
  assert.equal(byId.get('mlx-finetune')?.method, 'fine-tune');
  assert.equal(byId.get('unsloth-finetune')?.requiresCuda, true, 'unsloth requires CUDA');
  assert.equal(byId.get('unsloth-finetune')?.platform, 'cuda/nvidia');
  assert.equal(byId.get('model-soup')?.requiresCuda, true, 'soup requires CUDA');
  assert.equal(byId.get('model-soup')?.method, 'weight-averaging', 'soup is weight averaging');
  // Every method is a full descriptor with real, non-empty proof + steps + license.
  for (const m of MODEL_IMPROVEMENT_METHODS) {
    assert.ok(m.steps.length >= 3, `${m.id} has real steps`);
    assert.ok(m.inputs.length >= 1, `${m.id} has inputs`);
    assert.ok(m.whatItImproves.length > 0 && m.acceptanceProof.length > 0 && m.license.length > 0,
      `${m.id} carries whatItImproves + acceptanceProof + license`);
  }

  // ── Apple-Silicon Mac (no CUDA) → ONLY mlx available; soup + unsloth GATED with the CUDA reason ──
  const mac = planModelImprovement({ platform: 'darwin', hasCuda: false, arch: 'arm64' });
  assert.deepEqual(mac.available.map((m) => m.id), ['mlx-finetune'],
    'Mac: only mlx-finetune available now');
  assert.deepEqual(
    mac.gated.map((g) => g.method).sort(),
    ['model-soup', 'unsloth-finetune'],
    'Mac: soup + unsloth are gated',
  );
  for (const g of mac.gated) {
    assert.equal(g.reason, CUDA_GATE_REASON, `Mac: ${g.method} gated with the CUDA reason`);
    assert.match(g.reason, /requires CUDA GPU/, 'reason names the CUDA requirement');
    assert.match(g.reason, /NVIDIA\/Studio upgrade/, 'reason names the upgrade that unlocks it');
  }

  // ── CUDA hardware (post-upgrade) → ALL THREE available, nothing gated ────────────────────────────
  const cuda = planModelImprovement({ platform: 'linux', hasCuda: true, gpu: 'NVIDIA RTX' });
  assert.deepEqual(
    cuda.available.map((m) => m.id),
    ['mlx-finetune', 'unsloth-finetune', 'model-soup'],
    'CUDA: all three methods available',
  );
  assert.equal(cuda.gated.length, 0, 'CUDA: nothing gated');

  // A CUDA-equipped Apple Silicon box is a non-real edge; hasCuda still opens all three.
  const cudaMac = planModelImprovement({ platform: 'darwin', hasCuda: true, arch: 'arm64' });
  assert.equal(cudaMac.available.length, 3, 'hasCuda opens all three regardless of platform');
  assert.equal(cudaMac.gated.length, 0);

  // ── Non-CUDA, non-Apple-Silicon (e.g. an Intel/Windows box with no NVIDIA) → nothing runs; the ──
  //    two CUDA methods keep the CUDA reason, mlx is gated for the missing Apple-Silicon lane.
  const bareLinux = planModelImprovement({ platform: 'linux', hasCuda: false });
  assert.equal(bareLinux.available.length, 0, 'bare non-CUDA non-Mac: nothing available');
  assert.deepEqual(bareLinux.gated.map((g) => g.method), ['mlx-finetune', 'unsloth-finetune', 'model-soup']);
  assert.equal(bareLinux.gated.find((g) => g.method === 'unsloth-finetune')?.reason, CUDA_GATE_REASON);
  assert.equal(bareLinux.gated.find((g) => g.method === 'model-soup')?.reason, CUDA_GATE_REASON);
  assert.match(bareLinux.gated.find((g) => g.method === 'mlx-finetune')?.reason ?? '', /Apple Silicon/);

  // ── HARD GATE invariant: no CUDA-only method is EVER available without hasCuda ───────────────────
  for (const hw of [
    { platform: 'darwin', hasCuda: false, arch: 'arm64' },
    { platform: 'linux', hasCuda: false },
    { platform: 'win32', hasCuda: false },
    { platform: 'darwin', hasCuda: false, arch: 'x64' },
  ]) {
    const plan = planModelImprovement(hw);
    for (const m of plan.available) {
      assert.equal(m.requiresCuda, false, `no CUDA-only method leaks onto ${JSON.stringify(hw)}`);
    }
  }

  // ── Determinism: same input → identical output across repeated calls ─────────────────────────────
  const a = planModelImprovement({ platform: 'darwin', hasCuda: false, arch: 'arm64' });
  const b = planModelImprovement({ platform: 'darwin', hasCuda: false, arch: 'arm64' });
  assert.deepEqual(a, b, 'pure + deterministic: identical output for identical input');

  // ── Purity: nothing here executes training — the plan is data only, no callables on any method ───
  for (const m of MODEL_IMPROVEMENT_METHODS) {
    for (const v of Object.values(m)) {
      assert.notEqual(typeof v, 'function', `${m.id} exposes no executable — descriptor only`);
    }
  }

  console.log('model-improvement pipeline: catalog shape, Mac→mlx-only with CUDA-gated soup+unsloth, ' +
    'CUDA→all-three, hard-gate invariant, determinism, and no-auto-execute all passed.');
}

void main();

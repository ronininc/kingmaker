import { Router, type Request, type Response } from 'express';
import {
  getModelIntegrityStatus,
  verifyOllamaModelIntegrity,
  verifyModelFileIntegrity,
  pinAuthoritativeFingerprint,
  type ModelArtifactKind,
  type ModelWeightFormat,
} from '../runtime/model-integrity.js';
import { readKingmakerFeed } from '../runtime/kingmaker-alert-broadcast.js';

export const modelIntegrityRouter = Router();

// ── Boundary 1 (weights) operator surface — ROOT-gated at mount ────────────────────────────────
// Read-only posture plus explicit verify/pin actions. Verification is a state check that never
// loads, pulls, or mutates a model; it only hashes/probes and compares to the pinned baseline.

/** Integrity posture: pinned artifacts, recent integrity incidents, and the model-infection feed. */
modelIntegrityRouter.get('/status', (_req: Request, res: Response) => {
  const report = getModelIntegrityStatus(50);
  const infectionAlerts = readKingmakerFeed(undefined, 200).filter((alert) => alert.type === 'MODEL_INFECTION');
  res.json({ ok: true, data: { ...report, infectionAlerts } });
});

/** Verify every installed Ollama model's manifest digest against its trust-on-first-use pin. */
modelIntegrityRouter.post('/verify/ollama', async (_req: Request, res: Response) => {
  try {
    const verdicts = await verifyOllamaModelIntegrity({ timeoutMs: 4000 });
    res.json({ ok: true, data: { verdicts } });
  } catch (error) {
    res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

/** Verify a single on-disk weight file: format-safety scan (before any load) + hash-vs-pin. */
modelIntegrityRouter.post('/verify/file', async (req: Request, res: Response) => {
  const path = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
  if (!path) {
    res.status(400).json({ ok: false, error: 'A weight file path is required.' });
    return;
  }
  try {
    const verdict = await verifyModelFileIntegrity(path);
    res.json({ ok: true, data: { verdict } });
  } catch (error) {
    res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

/** Operator override — tighten an artifact with an authoritative known-good fingerprint. */
modelIntegrityRouter.post('/pin', (req: Request, res: Response) => {
  const artifactId = typeof req.body?.artifactId === 'string' ? req.body.artifactId.trim() : '';
  const kind = req.body?.kind === 'OLLAMA' || req.body?.kind === 'FILE' ? (req.body.kind as ModelArtifactKind) : null;
  const fingerprint = typeof req.body?.fingerprint === 'string' ? req.body.fingerprint.trim() : '';
  const format = typeof req.body?.format === 'string' ? (req.body.format as ModelWeightFormat) : undefined;
  if (!artifactId || !kind || !fingerprint) {
    res.status(400).json({ ok: false, error: 'artifactId, kind (OLLAMA|FILE), and fingerprint are required.' });
    return;
  }
  pinAuthoritativeFingerprint({ artifactId, kind, fingerprint, format });
  res.json({ ok: true, data: { artifactId, source: 'OPERATOR' } });
});

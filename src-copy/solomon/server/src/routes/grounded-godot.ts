// Grounded → Godot render route.
//
// Builds a validated Godot render request from a GroundedResponsePacket and
// renders it, preferring Godot and falling back to the app EvidenceGraphCanvas
// when Godot is unavailable/crashes/times out/rejects. Returns render-commit acks
// (mission/response/evidence IDs + monotonic sequence) that narration gates on.

import express, { Router } from 'express';
import { executeGodotRender } from '../runtime/godot/godot-adapter.js';
import {
  groundedPacketToGodotRenderRequest,
  renderGroundedPacket,
} from '../runtime_orchestrator/grounded-godot-bridge.js';
import type { GroundedResponsePacket } from '../runtime_orchestrator/grounded-response-packet.js';

export const groundedGodotRouter = Router();

const truth = {
  godotRendersValidatedCommandsOnly: true,
  godotNeverGovernsOrExecutesConnectors: true,
  appCanvasFallbackAlways: true,
  narrationGatesOnRenderCommitAck: true,
};

function requestedAtIso(): string {
  return new Date().toISOString();
}

function safeAsync<T>(res: express.Response, fn: () => Promise<T>) {
  return fn()
    .then((data) => res.json({ ok: true, ...truth, data }))
    .catch((error) => res.status(400).json({ ok: false, ...truth, error: error instanceof Error ? error.message : 'GROUNDED_GODOT_FAILED' }));
}

// Build only: packet -> validated RenderRequest + node/edge render commands.
groundedGodotRouter.post('/build', (req, res) =>
  safeAsync(res, async () => {
    const packet = req.body?.packet as GroundedResponsePacket | undefined;
    if (!packet) throw new Error('packet is required');
    const missionId = String(req.body?.missionId ?? 'mission');
    const responseId = String(req.body?.responseId ?? packet.packetId);
    return groundedPacketToGodotRenderRequest(packet, { missionId, responseId, requestedAt: requestedAtIso() });
  }),
);

// Render with fallback: prefers Godot, falls back to the app canvas.
// FAILURE MEMORY kills the biggest artificial latency in the voice loop: on a host
// where headless Godot cannot commit (no GPU capture), every turn used to burn the
// full 20s timeout before falling back to the instant app-canvas commit — measured
// live. After a non-COMPLETED run, Godot is skipped for 10 minutes (the acks and
// disclosure are identical either way; nothing is lost but the wait). Callers on a
// latency budget can also pass fastRender:true to skip Godot outright.
let godotLastFailureMs = 0;
const GODOT_RETRY_AFTER_MS = 10 * 60 * 1000;

groundedGodotRouter.post('/render', (req, res) =>
  safeAsync(res, async () => {
    const packet = req.body?.packet as GroundedResponsePacket | undefined;
    if (!packet) throw new Error('packet is required');
    const missionId = String(req.body?.missionId ?? 'mission');
    const responseId = String(req.body?.responseId ?? packet.packetId);
    const now = requestedAtIso();
    const skipGodot = req.body?.fastRender === true
      || (godotLastFailureMs > 0 && Date.now() - godotLastFailureMs < GODOT_RETRY_AFTER_MS);
    // The real Godot pipeline; in a GPU-less/headless host it returns a
    // non-COMPLETED status and the bridge falls back to the app canvas.
    return renderGroundedPacket(
      packet,
      { missionId, responseId, requestedAt: now, committedAt: now },
      skipGodot ? undefined : async (request) => {
        const status = (await executeGodotRender(request, { timeoutMs: 20_000 })).status;
        if (status !== 'COMPLETED') godotLastFailureMs = Date.now();
        else godotLastFailureMs = 0;
        return status;
      },
    );
  }),
);

export const GROUNDED_GODOT_ROUTE = '/api/grounded-godot';

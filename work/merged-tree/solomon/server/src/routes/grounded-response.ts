// Grounded response route — build and validate the one governed render+narration
// packet, and expose the canonical governed sequence (render commits before the
// cues that depend on them). The client consumes THIS ordering; it must not
// speak a cue whose render has not committed.

import express, { Router } from 'express';
import type { RuntimeExecutionTrace } from '../runtime_orchestrator/runtime-model.js';
import {
  type GroundedResponsePacket,
  groundedPacketFromRuntimeTrace,
  validateGroundedResponsePacket,
  buildGovernedSequence,
} from '../runtime_orchestrator/grounded-response-packet.js';
import { applyPersonalityToPacket } from '../runtime/personality/grounded-personality.js';
import type { ResponseContext } from '../runtime/personality/solomon-personality.js';
import { stylePersonalityResponseGoverned, validateStyledResponse } from '../runtime/personality/solomon-personality.js';
import { applyCommunicationCadence, observeCommunicationStyle } from '../runtime/personality/communication-style-profile.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';

export const groundedResponseRouter = Router();

const truth = {
  oneGovernedPacket: true,
  ttsSpeaksOnlyAfterRenderCommit: true,
  bargeInPreservesEvidence: true,
  failClosedOnDanglingReference: true,
};

function safe<T>(res: express.Response, fn: () => T) {
  try {
    res.json({ ok: true, ...truth, data: fn() });
  } catch (error) {
    res.status(400).json({ ok: false, ...truth, error: error instanceof Error ? error.message : 'GROUNDED_RESPONSE_FAILED' });
  }
}

groundedResponseRouter.get('/contract', (_req, res) =>
  safe(res, () => ({
    ...truth,
    schemaVersion: 'grounded-response-packet-v1',
    nodeKinds: ['source', 'claim', 'unknown', 'contradiction', 'proof'],
    sequenceStepTypes: ['render_commit', 'speak'],
  })),
);

// Build a validated packet from a runtime execution trace and return its
// canonical governed sequence. Personality (delivery only) is applied to the ONE
// packet as a presentation envelope — the packet/sequence never change. Absent or
// invalid settings resolve to offensiveLevel=0 / followUp=12 / roasting=false.
groundedResponseRouter.post('/build', (req, res) =>
  safe(res, () => {
    const trace = req.body?.trace as RuntimeExecutionTrace | undefined;
    if (!trace || !Array.isArray(trace.workspace_updates) || !Array.isArray(trace.narration_segments)) {
      throw new Error('trace with workspace_updates[] and narration_segments[] is required');
    }
    const packet = groundedPacketFromRuntimeTrace(trace);
    const validation = validateGroundedResponsePacket(packet);
    const context = (req.body?.responseContext as ResponseContext | undefined) ?? 'private_operator';
    const { presentation } = applyPersonalityToPacket(packet, req.body?.personalitySettings, context);
    return {
      packet,
      validation,
      sequence: validation.valid ? buildGovernedSequence(packet) : [],
      presentation,
    };
  }),
);

// Apply governed personality to a hand-authored packet. The packet is unchanged;
// the styled prose + invariance proof ride in the presentation envelope. One
// packet, one governed content set — never a second independent answer.
groundedResponseRouter.post('/styled', (req, res) =>
  safe(res, () => {
    const packet = req.body?.packet as GroundedResponsePacket | undefined;
    if (!packet) throw new Error('packet is required');
    const validation = validateGroundedResponsePacket(packet);
    if (!validation.valid) throw new Error(`invalid packet: ${validation.errors.join('; ')}`);
    const context = (req.body?.responseContext as ResponseContext | undefined) ?? 'private_operator';
    const extra = {
      proposedActions: req.body?.proposedActions,
      criticalWarnings: req.body?.criticalWarnings,
      connectorStatuses: req.body?.connectorStatuses,
    };
    const { presentation } = applyPersonalityToPacket(packet, req.body?.personalitySettings, context, extra);
    return { packet, presentation };
  }),
);

// Final-presentation seam for voice answers. The answer is the immutable claim;
// personality may append delivery tissue but cannot rewrite or omit a character.
groundedResponseRouter.post('/styled-text', (req, res) => {
  // #127 tenant edge: resolve the tenant through the hardened bound resolver (guest 'primary' for the
  // local owner) BEFORE any styling. A request naming a foreign/unknown tenant is denied (403), never
  // silently honored the way the old `req.body.tenantId ?? 'primary'` fallback was.
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }
  safe(res, () => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) throw new Error('text is required');
    const content = { claims: [text], criticalWarnings: [], verbatimTokens: [], proposedActions: [], uncertainties: [], connectorStatuses: [], approvals: [] };
    const context = (req.body?.responseContext as ResponseContext | undefined) ?? 'private_operator';
    const styled = stylePersonalityResponseGoverned(content, req.body?.personalitySettings, context);
    const validation = validateStyledResponse(styled, content);
    const userId=typeof req.body?.userId==='string'?req.body.userId.slice(0,200):'local-owner';
    const operatorText=typeof req.body?.operatorText==='string'?req.body.operatorText.slice(0,2_000):'';
    const communicationStyle=operatorText?observeCommunicationStyle({tenantId,userId,text:operatorText}):null;
    const canonicalStyled=validation.valid?styled.styledSpokenSummary:text;
    const cadenceText=communicationStyle?applyCommunicationCadence(canonicalStyled,communicationStyle):canonicalStyled;
    return { text:cadenceText, profile:styled.envelope.profile, invarianceValid:validation.valid, communicationStyle };
  });
});

// Validate a hand-authored packet (fail-closed on dangling references).
groundedResponseRouter.post('/validate', (req, res) =>
  safe(res, () => {
    const packet = req.body?.packet as GroundedResponsePacket | undefined;
    if (!packet) throw new Error('packet is required');
    return validateGroundedResponsePacket(packet);
  }),
);

// Return the governed render-before-speak sequence for a validated packet.
groundedResponseRouter.post('/sequence', (req, res) =>
  safe(res, () => {
    const packet = req.body?.packet as GroundedResponsePacket | undefined;
    if (!packet) throw new Error('packet is required');
    return buildGovernedSequence(packet);
  }),
);

export const GROUNDED_RESPONSE_ROUTE = '/api/grounded-response';

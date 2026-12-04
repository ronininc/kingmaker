// WP5 — registers the turn interceptor (CS_KEYS.interceptor). Idempotent.
// routes/conversation.ts looks the interceptor up per turn, so an app that never calls this keeps
// the legacy turn path byte-for-byte (tests/control-turn-integration T7).
import { CS_KEYS, registerControlService } from '../contracts.js';
import { createTurnInterceptor } from './interceptor.js';

export function registerTurnIntegration(): void {
  registerControlService(CS_KEYS.interceptor, createTurnInterceptor());
}

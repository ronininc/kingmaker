// availability.mjs — the Kingmaker-availability switch.
//
// Doctrine (SPEC W3): CRM fallback routing engages ONLY when the local
// Kingmaker installation reports unavailable. Available -> the CRM router
// does not engage at all (local routing governs). Unknown -> fail closed:
// no engagement. An explicit `kingmaker_available: false` is the only
// state that opens the router.
//
// THE SEAM (deploy's business, named here, not built here):
// in the live CRM, the availability value is produced CRM-side from the
// Kingmaker installation's health signal — the dock registry / heartbeat
// surface of the deployed Worker (cf. the ronininc-crm-dock staging tree's
// DockHub registry + heartbeat discipline, and the CRM's agent-readiness
// surface). That producer does NOT exist in this package and must not be
// faked here: this module defines the CONSUMER side of the seam — the
// provider interface and the state-file shape the CRM producer will write.
//
// State shape (kingmaker-availability/1):
//   {
//     "schema": "kingmaker-availability/1",
//     "kingmaker_available": false,
//     "installation_id": "…",          // which installation this describes
//     "reported_at": "ISO-8601",       // when the signal was produced
//     "source": "crm-health-producer"  // who produced it
//   }

import { readFileSync } from 'node:fs';

export const AVAILABILITY_SCHEMA = 'kingmaker-availability/1';

/** Provider interface: any object with getAvailability() -> state | null. */
export function staticProvider(state) {
  return { getAvailability: () => state };
}

export function fileProvider(path) {
  return {
    getAvailability: () => loadAvailabilityFile(path),
  };
}

export function loadAvailabilityFile(path) {
  const raw = readFileSync(path, 'utf8');
  const parsed = JSON.parse(raw);
  return validateAvailability(parsed);
}

export function validateAvailability(state) {
  if (!state || typeof state !== 'object') return null;
  if (typeof state.kingmaker_available !== 'boolean') return null;
  return {
    schema: state.schema ?? AVAILABILITY_SCHEMA,
    kingmaker_available: state.kingmaker_available,
    installation_id: state.installation_id ?? null,
    reported_at: state.reported_at ?? null,
    source: state.source ?? null,
  };
}

/**
 * Decide engagement from an availability state.
 * @returns {{ engaged: boolean, reason: string }}
 */
export function engagement(state) {
  const valid = validateAvailability(state);
  if (!valid) {
    return { engaged: false, reason: 'AVAILABILITY_UNKNOWN_FAIL_CLOSED' };
  }
  if (valid.kingmaker_available) {
    return { engaged: false, reason: 'KINGMAKER_AVAILABLE_LOCAL_ROUTING_GOVERNS' };
  }
  return { engaged: true, reason: 'KINGMAKER_UNAVAILABLE_FALLBACK_ENGAGED' };
}

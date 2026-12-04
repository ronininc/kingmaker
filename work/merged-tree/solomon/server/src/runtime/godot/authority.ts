/**
 * Solomon Twin Renderer — authority / truth-state model.
 *
 * Every render request, run, scene object, exported artifact, and result
 * manifest exposes an authority state. A Godot result proves ONLY what actually
 * happened: the declared input, scene version, runtime configuration, and engine
 * version produced the declared artifact or simulation result. A simulated or
 * derived result must never be promoted to verified evidence, physical
 * validation, manufacturing/deployment readiness, or factual real-world
 * confirmation by promotion alone.
 */

export const RENDER_AUTHORITIES = [
  'OBSERVATION_NOT_TRUTH',
  'SOURCE_CAPTURE',
  'DERIVED_VISUALIZATION',
  'SIMULATED',
  'RECONSTRUCTION',
  'USER_SUPPLIED_MODEL',
  'PLANNED',
  'LIVE_RUNTIME',
  'DEGRADED',
  'CONFIG_HOLD',
  'BLOCKED',
  'FAILED',
] as const;

export type RenderAuthority = (typeof RENDER_AUTHORITIES)[number];

export function isRenderAuthority(value: unknown): value is RenderAuthority {
  return typeof value === 'string' && (RENDER_AUTHORITIES as readonly string[]).includes(value);
}

/**
 * Authorities a Godot render may legitimately CLAIM for its own output. A Godot
 * run can never assert LIVE_RUNTIME (real-world runtime truth), SOURCE_CAPTURE
 * (that authority belongs to the capture pipeline that produced the source), or
 * OBSERVATION_NOT_TRUTH as a *result*. The renderer produces derived
 * visualizations, simulations, or reconstructions — never promoted reality.
 */
export const GODOT_RESULT_AUTHORITIES: readonly RenderAuthority[] = [
  'DERIVED_VISUALIZATION',
  'SIMULATED',
  'RECONSTRUCTION',
  'DEGRADED',
];

export function isGodotResultAuthority(value: unknown): value is RenderAuthority {
  return isRenderAuthority(value) && (GODOT_RESULT_AUTHORITIES as readonly string[]).includes(value);
}

/**
 * Authorities that must NEVER be produced by promoting a Godot artifact. These
 * are real-world / evidentiary truth states the renderer cannot manufacture.
 */
export const NON_PROMOTABLE_AUTHORITIES: readonly RenderAuthority[] = [
  'LIVE_RUNTIME',
  'SOURCE_CAPTURE',
  'OBSERVATION_NOT_TRUTH',
];

export interface AuthorityDisclaimer {
  authority: RenderAuthority;
  disclaimer: string;
  requiresVisibleDisclaimer: boolean;
}

const DISCLAIMERS: Record<RenderAuthority, string> = {
  OBSERVATION_NOT_TRUTH: 'Observation only. This is not a truth claim.',
  SOURCE_CAPTURE: 'Source capture. Authority belongs to the capture pipeline, not to this render.',
  DERIVED_VISUALIZATION: 'Derived visualization. Rendered from governed data; not independent evidence or physical validation.',
  SIMULATED: 'Simulated. This did not occur in the real world and does not validate real-world behavior.',
  RECONSTRUCTION: 'Reconstruction. An approximate rebuild, not a direct recording of what occurred.',
  USER_SUPPLIED_MODEL: 'User-supplied model. Provenance and accuracy are the operator’s responsibility.',
  PLANNED: 'Planned. Not executed. No real-world side effect has occurred.',
  LIVE_RUNTIME: 'Live runtime state.',
  DEGRADED: 'Degraded render. The requested fidelity was not achieved; see degraded capabilities.',
  CONFIG_HOLD: 'Config hold. The renderer is configured but not yet verified available.',
  BLOCKED: 'Blocked. The render could not proceed under current governance or hardware.',
  FAILED: 'Failed. The render did not complete; see errors.',
};

/** Authorities whose disclaimer MUST remain visible on-screen and in artifacts. */
const VISIBLE_DISCLAIMER_AUTHORITIES: readonly RenderAuthority[] = [
  'DERIVED_VISUALIZATION',
  'SIMULATED',
  'RECONSTRUCTION',
  'USER_SUPPLIED_MODEL',
  'PLANNED',
  'DEGRADED',
];

export function authorityDisclaimer(authority: RenderAuthority): AuthorityDisclaimer {
  return {
    authority,
    disclaimer: DISCLAIMERS[authority],
    requiresVisibleDisclaimer: (VISIBLE_DISCLAIMER_AUTHORITIES as readonly string[]).includes(authority),
  };
}

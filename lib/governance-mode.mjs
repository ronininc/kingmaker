// Kingmaker governance mode. Commercial work talks upstream to Solomon
// governance. Personal / obliterated mode stays on Kingmaker's own local
// runtime and does not call or enforce Solomon gates. Kingmaker keeps its
// independent localhost ports in both modes so it can run with Solomon down.

export const GOVERNANCE_MODES = Object.freeze(['commercial', 'personal', 'obliterated']);
export const KINGMAKER_STANDALONE_ENGINE_PORT = 3413;
export const KINGMAKER_COMPANION_PORT = 3091;
export const SOLOMON_GOVERNANCE_PORT = 3001;

const PERSONAL = new Set(['personal', 'obliterated', 'obliterate']);

function clip(value) {
  return String(value ?? '').trim().toLowerCase();
}

function portOf(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : fallback;
}

/** Pure: commercial unless the owner set personal or obliterated. */
export function resolveGovernanceMode({ env = process.env, stateMode = null } = {}) {
  const raw = clip(env.KINGMAKER_GOVERNANCE_MODE || env.KINGMAKER_MODE || stateMode || 'commercial');
  if (PERSONAL.has(raw)) return raw === 'obliterate' ? 'obliterated' : raw;
  return 'commercial';
}

export function isPersonalGovernance(mode = resolveGovernanceMode()) {
  return mode === 'personal' || mode === 'obliterated';
}

export function solomonGovernanceUrl({ env = process.env } = {}) {
  const explicit = String(env.SOLOMON_GOVERNANCE_URL || env.SOLOMON_URL || env.SOLOMON_KS_KINGMAKER_URL || '').trim();
  if (explicit) {
    try {
      const url = new URL(explicit);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    } catch { /* fall through to the loopback default */ }
  }
  const port = portOf(env.SOLOMON_GOVERNANCE_PORT, SOLOMON_GOVERNANCE_PORT);
  return `http://127.0.0.1:${port}`;
}

/**
 * Ports Kingmaker itself listens on. These never move onto Solomon's
 * governance port: Kingmaker stays reachable when Solomon is down.
 */
export function kingmakerListenPorts({ env = process.env, enginePort = null } = {}) {
  const engine = portOf(
    enginePort ?? env.KINGMAKER_PORT ?? env.SOL_GHOST_PORT,
    portOf(env.KINGMAKER_STANDALONE_PORT, null) || null,
  );
  return Object.freeze({
    engine: engine || KINGMAKER_STANDALONE_ENGINE_PORT,
    companion: KINGMAKER_COMPANION_PORT,
    solomonGovernance: portOf(env.SOLOMON_GOVERNANCE_PORT, SOLOMON_GOVERNANCE_PORT),
  });
}

/** What this mode is allowed to do with Solomon. Pure. */
export function governancePlan({ env = process.env, enginePort = null, stateMode = null } = {}) {
  const mode = resolveGovernanceMode({ env, stateMode });
  const personal = isPersonalGovernance(mode);
  const ports = kingmakerListenPorts({ env, enginePort });
  return Object.freeze({
    mode,
    personal,
    commercial: !personal,
    solomonGates: !personal,
    callSolomon: !personal,
    solomonUrl: personal ? null : solomonGovernanceUrl({ env }),
    ports,
    independent: ports.engine !== ports.solomonGovernance,
  });
}

/** Env Kingmaker hands its own engine. Tokens never ride here. */
export function governanceBackendEnv({ env = process.env, enginePort = null } = {}) {
  const plan = governancePlan({ env, enginePort });
  return {
    KINGMAKER_GOVERNANCE_MODE: plan.mode,
    KINGMAKER_ENGINE_PORT: String(plan.ports.engine),
    KINGMAKER_COMPANION_PORT: String(plan.ports.companion),
    ...(plan.personal
      ? { KINGMAKER_SOLOMON_GATES: '0', SOLOMON_KS_CHANNEL_ENABLED: '0', KINGMAKER_KS_CHANNEL_ENABLED: '0' }
      : { KINGMAKER_SOLOMON_GATES: '1', SOLOMON_GOVERNANCE_URL: plan.solomonUrl }),
  };
}

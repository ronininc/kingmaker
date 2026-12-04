// index.mjs — public surface of the W3 fallback router.
export { FallbackRouter, buildDispatchPackage, loadRegistryFromJson, FALLBACK_DESK, FALLBACK_REASONS, THRESHOLDS, DISPATCH_INSTRUCTION, validateResultEnvelope } from './router.mjs';
export { TAXONOMY, CLASS_IDS, classifyAgent, classifyTask, classById } from './taxonomy.mjs';
export { checkReserved, RESERVED_CATEGORIES } from './reserved.mjs';
export { staticProvider, fileProvider, loadAvailabilityFile, validateAvailability, engagement, AVAILABILITY_SCHEMA } from './availability.mjs';
export { Ledger } from './ledger.mjs';
export { indexRegistry, rankDesks, scoreDesk, WEIGHTS } from './scoring.mjs';

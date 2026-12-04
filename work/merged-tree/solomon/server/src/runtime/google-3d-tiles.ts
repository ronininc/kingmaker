// GOOGLE PHOTOREALISTIC 3D TILES — the KEYED live source that feeds the source-agnostic parser in
// three-d-tiles.ts. Consistent with the God's Eye egress policy (gods-eye-geospatial-fetch.ts): a keyed
// source is NOT put on the keyless public lane and does NOT get a parallel key store — its key lives in
// the one credential vault. This module only reports whether that key is present and builds the root
// URL template; it performs NO fetch. So the b3dm/tileset PARSER is fully usable offline today, and the
// live Google pull lights up the moment a Google Maps Platform key is added to the vault (a governed
// vault-key action), with nothing here to change.

import { listCredentialMetadata } from '../storage/credentials-vault.js';

/** Vault service id under which a Google Maps Platform key is stored. */
export const GOOGLE_3D_TILES_SERVICE = 'google-3d-tiles';
/** The Google Photorealistic 3D Tiles root tileset endpoint (key supplied as a query param at fetch). */
export const GOOGLE_3D_TILES_ROOT = 'https://tile.googleapis.com/v1/3dtiles/root.json';

export interface Google3dTilesStatus {
  /** True when a key is in the vault — live fetch is then a governed vault-key action (still not done here). */
  available: boolean;
  /** Whether a key was found in the vault. */
  hasKey: boolean;
  reason: string;
  /** The root URL template (never with a real key interpolated). */
  rootUrlTemplate: string;
}

/**
 * Report whether Google 3D Tiles can be fetched live — purely by checking the vault for a key (metadata
 * only; the secret is never read here). Fail-safe: any vault error reports unavailable. The parser is
 * ready regardless; this only gates the keyed live pull.
 */
export function google3dTilesLiveStatus(): Google3dTilesStatus {
  let hasKey = false;
  try {
    hasKey = listCredentialMetadata(GOOGLE_3D_TILES_SERVICE).length > 0;
  } catch {
    hasKey = false;
  }
  return hasKey
    ? {
        available: true,
        hasKey: true,
        reason: 'A Google Maps Platform key is in the vault — live 3D Tiles fetch is a governed vault-key action; the tileset + b3dm parser consumes the content.',
        rootUrlTemplate: `${GOOGLE_3D_TILES_ROOT}?key=…`,
      }
    : {
        available: false,
        hasKey: false,
        reason: 'No Google Maps Platform key in the vault — the b3dm + tileset PARSER is ready and source-agnostic (open tilesets work now); live Google 3D Tiles fetch is unavailable until a key is added.',
        rootUrlTemplate: `${GOOGLE_3D_TILES_ROOT}?key=YOUR_KEY`,
      };
}

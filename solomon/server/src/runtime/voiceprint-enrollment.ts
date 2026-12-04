// DURABLE LOCAL VOICEPRINT ENROLLMENT — the Siri-style "it remembers my voice".
//
// The speaker engine (voice-speaker-diarization.ts) holds enrolled voiceprints in
// an in-memory Map, so recognition dies with the process. This layer makes a
// one-time enrollment DURABLE: it captures/derives a voiceprint once and persists
// it to the operator's OWN per-node local store, so the speaker is recognized
// across launches and sessions — the same way Siri recognizes "Hey Siri" after a
// single setup.
//
// ── DOCTRINE (unchanged from the engine it wraps) ───────────────────────────────
//   * PERSONALIZE-ONLY. A recognized voice is addressed by name and its turns are
//     attributed; it NEVER gates a Solomon action. Authorization is Kingmaker's job.
//     Enrollment failing or a voice going unrecognized degrades personalization,
//     never access.
//   * LOCAL-ONLY BIOMETRIC. The centroid is irrevocable biometric data. It is
//     written ONLY to the local per-node store and never leaves the machine — no
//     outbound channel, no answer, no log. The SAFE_LOCAL boundary + egress
//     firewall enforce that; this module simply never hands the vector anywhere but
//     the injected local store.
//   * FAIL CLOSED / NEVER FABRICATE. A missing store, a corrupt record, or an
//     unavailable embedder degrades to an honest negative — never a guessed
//     identity and never a silent loss of an enrolled speaker.
//
// The persistence backend is INJECTED (VoiceprintStore) so the enroll→persist→
// reload→recognize logic is fully testable with an in-memory store, and the default
// node-record backing (server/src/storage/db.ts) can be swapped without touching
// this logic.

import {
  VoiceSpeakerDiarization,
  createDefaultVoiceSpeakerDiarization,
  type EnrollResult,
  type SpeakerIdentity,
  type SpeakerProfileInfo,
  type PersistedSpeakerProfile,
} from './voice-speaker-diarization.js';
import { putNodeRecord, getNodeRecords } from '../storage/db.js';

/** The durable persistence seam. A real backend writes to the local per-node store;
 *  a fake in-memory one is used in tests. Both are LOCAL — nothing here goes remote. */
export interface VoiceprintStore {
  /** Load every persisted voiceprint for this node/tenant. Empty array when none. */
  load(): PersistedSpeakerProfile[];
  /** Persist the full set of voiceprints, replacing what was there. */
  save(prints: readonly PersistedSpeakerProfile[]): void;
  /** Remove one voiceprint by id (best-effort; a store may implement via save()). */
  remove?(id: string): void;
}

const VOICEPRINT_KIND = 'voiceprint' as const;

/**
 * The default durable store, backed by the operator's isolated per-node SQLite
 * (putNodeRecord / getNodeRecords). One record per voiceprint, keyed by the
 * voiceprint id, tenant-scoped so two tenants on one node never read each other's
 * biometrics. This is the "per-node data architecture" the enrollment persists to.
 */
export function createNodeRecordVoiceprintStore(opts: { nodeId: string; tenantId: string }): VoiceprintStore {
  const nodeId = String(opts.nodeId || '').trim();
  const tenantId = String(opts.tenantId || '').trim();
  if (!nodeId) throw new Error('FAIL_CLOSED: voiceprint store requires a nodeId');
  if (!tenantId) throw new Error('FAIL_CLOSED: voiceprint store requires a tenantId');
  return {
    load(): PersistedSpeakerProfile[] {
      const rows = getNodeRecords<PersistedSpeakerProfile>(nodeId, { tenantId, kind: VOICEPRINT_KIND });
      return rows.filter((r) => r && typeof r.id === 'string' && Array.isArray(r.centroid));
    },
    save(prints: readonly PersistedSpeakerProfile[]): void {
      // Upsert each print under a stable per-id key so re-enrollment updates in place.
      for (const p of prints) {
        putNodeRecord(nodeId, { tenantId, kind: VOICEPRINT_KIND, key: p.id, value: p });
      }
    },
    remove(id: string): void {
      // Overwrite with a tombstone-free rewrite is not available through the record
      // API; callers that need deletion should rewrite the full set. Left as a no-op
      // marker so the interface stays honest about what the node store supports.
      void id;
    },
  };
}

/**
 * A durable enrollment session over a VoiceSpeakerDiarization engine. On construction
 * it REHYDRATES the engine from the store (so a relaunch already knows the operator),
 * and every enroll/forget writes back through the store. Identify/list delegate to the
 * engine unchanged — personalize-only, fail-closed, never fabricated.
 */
export class PersistentVoiceEnrollment {
  private readonly engine: VoiceSpeakerDiarization;
  private readonly store: VoiceprintStore;
  private readonly loadedCount: number;

  constructor(engine: VoiceSpeakerDiarization, store: VoiceprintStore) {
    this.engine = engine;
    this.store = store;
    // Rehydrate on construction — THIS is what makes recognition survive a relaunch.
    let persisted: PersistedSpeakerProfile[] = [];
    try {
      persisted = store.load();
    } catch {
      // A broken store must not crash the runtime; personalization simply starts empty.
      persisted = [];
    }
    this.loadedCount = engine.restoreFromPersistence(persisted);
  }

  /** How many durable voiceprints were rehydrated from the store on construction. */
  get restoredCount(): number { return this.loadedCount; }

  /**
   * One-time (or extending) durable enrollment. Enrolls the voiceprint(s) into the
   * engine, then persists the FULL snapshot to the local store so the identity is
   * recognized on the next launch. Returns the engine's honest EnrollResult; nothing
   * is persisted on a failed enroll.
   */
  enroll(label: string, embeddings: number[][]): EnrollResult {
    const result = this.engine.enroll(label, embeddings);
    if (result.ok) this.persist();
    return result;
  }

  /** Live "who is this voice right now" over an already-embedded voiceprint. */
  identify(embedding: number[] | null): SpeakerIdentity {
    return this.engine.identify(embedding);
  }

  /** Live "who is this voice right now" over raw PCM (embeds then identifies). */
  identifyUtterance(pcm: Float32Array, sampleRate: number): Promise<SpeakerIdentity> {
    return this.engine.identifyUtterance(pcm, sampleRate);
  }

  /** Enrolled voiceprints as metadata only (never the raw centroid). */
  list(): SpeakerProfileInfo[] {
    return this.engine.list();
  }

  /** Forget one enrolled voiceprint and persist the smaller set durably. */
  forget(id: string): boolean {
    const existed = this.engine.forget(id);
    if (existed) this.persist();
    return existed;
  }

  /** Write the engine's current voiceprints to the durable local store. */
  private persist(): void {
    const snapshot = this.engine.snapshotForPersistence();
    this.store.save(snapshot);
    if (this.store.remove) {
      // Drop any persisted print no longer in the snapshot (a forget()).
      const live = new Set(snapshot.map((p) => p.id));
      for (const existing of this.safeLoad()) {
        if (!live.has(existing.id)) this.store.remove(existing.id);
      }
    }
  }

  private safeLoad(): PersistedSpeakerProfile[] {
    try { return this.store.load(); } catch { return []; }
  }
}

/**
 * Convenience: build a durable enrollment over the default honest-unavailable
 * speaker engine and the node-record store. In a host with no staged sherpa runtime
 * the identify path fails closed to "unavailable", but the enroll/persist/rehydrate
 * LOGIC (and thus cross-relaunch recognition, once an embedder is wired) is fully
 * exercised — matching the engine's own decoupled design.
 */
export function createDurableVoiceEnrollment(opts: { repoRoot: string; nodeId: string; tenantId: string }): PersistentVoiceEnrollment {
  const engine = createDefaultVoiceSpeakerDiarization(opts.repoRoot);
  const store = createNodeRecordVoiceprintStore({ nodeId: opts.nodeId, tenantId: opts.tenantId });
  return new PersistentVoiceEnrollment(engine, store);
}

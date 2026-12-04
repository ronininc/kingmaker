// ── WorkerSignal — the agnostic worker→coordinator signal envelope ─────────────────────────────
// A sovereign worker node (server/src/worker/sovereign-worker-service.ts) is isolated from the main
// server's alert/governance stores by design: its ONLY outbound paths are enroll()/heartbeat(),
// which carry registration + liveness, never job-derived events. So anything a worker needs the
// coordinator to KNOW about a job — a refused/infected model weight today, other classes tomorrow —
// rides back on the synchronous HTTP response envelope as a `signals: WorkerSignal[]` array.
//
// This is deliberately KIND-AGNOSTIC: the worker attaches signals without knowing where they go,
// and ONE coordinator-side router (server/src/runtime/worker-signal-connector.ts) maps each `kind`
// to its main-server sink (e.g. MODEL_INFECTION → the Kingmaker alert bus). Adding a new signal
// class is a new `kind` + one router case — never new per-call-site wiring.
//
// SANITIZED BY CONTRACT: a WorkerSignal is logic-only — status codes, class labels, counts. It must
// NEVER carry raw model bytes, file contents, secrets, or customer data. The final sink scrubs
// again, but the envelope itself is built to be safe to transport across the node boundary.

export type WorkerSignalKind = 'MODEL_INFECTION';

export interface WorkerSignal {
  /** Discriminator the coordinator routes on. Open string so an unknown kind is logged, not dropped. */
  kind: WorkerSignalKind | (string & {});
  /** Whether the worker already handled/contained it (e.g. failed closed and did not adopt the weight). */
  contained: boolean;
  /** Short logic-only description. Scrubbed again at the final sink. */
  detail?: string;
  /** Kind-specific sanitized fields (e.g. boundary/status/artifactClass for MODEL_INFECTION). */
  attributes?: Record<string, string | number | boolean>;
}

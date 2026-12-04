// THE CLOUDFLARE PAGES DEPLOY CONNECTOR AS A GOVERNED PIPE CONSUMER.
//
// ── WHAT THIS WIRES ──────────────────────────────────────────────────────────
//
// The #1 substrate lets CodeGen publish a `codegen_site` artifact; the connector
// pipe (connector-piping-runtime) governs handing one connector's output to the
// next. This module makes the REAL Cloudflare Pages deploy connector a first-
// class pipe CONSUMER: it consumes a `codegen_site` artifact and produces a
// `connector_result` artifact that is the governed, hash-pinned DEPLOYMENT PLAN.
//
// The connector's OWN hook logic runs through the pipe — the same
// prepareCloudflareDeploymentFromCodegen the live deploy path uses re-runs the
// real artifact validation (project-type, content-hash binding, validation
// truth) and the real public-file filter. What it does NOT do is touch the wire:
// the pipe's consume hook is in-memory only (fs stat, no network, no wrangler).
// The live upload stays operator-gated inside deployCodegenProjectToCloudflare —
// exactly the merchant-write shape, where the governed transport is provable
// while the live external call still needs a real, operator-owned account.
//
// ── GOVERNANCE IDENTITY ──────────────────────────────────────────────────────
//
// A Cloudflare Pages deploy runs under the operator-owned local Wrangler CLI
// profile, so the hop is governed as an `os_terminal`/`apply` action (the
// credential-less operator-terminal adapter). The pipe creates and approves an
// orchestration proposal against that identity before this connector ever
// consumes the upstream artifact — no self-authorized data movement.
//
// ── FAIL CLOSED ──────────────────────────────────────────────────────────────
//
//   • Upstream artifact is not a codegen_site → refuse.
//   • Upstream artifact does not name a CodeGen project → refuse.
//   • Upstream artifact does not pin a validated content hash → refuse.
//   • Content hash does not match the on-disk validated proof → refuse
//     (CODEGEN_ARTIFACT_HASH_MISMATCH, from the shared preparation core).
//
// A refused consume throws; the pipe produces no downstream artifact.

import type { ArtifactRecord } from '../storage/artifact-substrate.js';
import type { PipeConnector } from './connector-piping-runtime.js';
import type { ConnectorAdapterId, ConnectorActionKind } from './connector-orchestration-runtime.js';
import {
  prepareCloudflareDeploymentFromCodegen,
  type PreparedCloudflareDeployment,
} from './cloudflare-pages-deployment.js';

export interface CloudflarePipeConnectorConfig {
  /** The Cloudflare Pages project the consumed site would be deployed to. */
  cloudflareProjectName: string;
  /** Optional production/preview branch (defaults to main). */
  branch?: string;
  /** Override the connector's provenance id (defaults to 'cloudflare-pages'). */
  connectorId?: string;
  /** Override the governance adapter identity (defaults to the operator terminal). */
  adapterId?: ConnectorAdapterId;
  /** Override the governed action kind (defaults to 'apply'). */
  actionKind?: ConnectorActionKind;
}

/**
 * The payload shape the connector writes into the produced `connector_result`
 * artifact: the prepared, hash-pinned deployment plan plus explicit flags that it
 * is NOT live and still requires an operator-gated execution.
 */
export interface CloudflareDeploymentPlanArtifact {
  connector: 'cloudflare-pages';
  preparedDeployment: PreparedCloudflareDeployment;
  live: false;
  operatorGated: true;
}

/** Resolve the CodeGen project id + validated content hash a codegen_site artifact
 * points at. Fails closed on anything that is not a hash-pinned codegen_site. */
function resolveDeployBinding(upstream: ArtifactRecord): { projectId: string; contentHash: string } {
  if (upstream.kind !== 'codegen_site') {
    throw new Error(`FAIL_CLOSED: cloudflare-pages connector consumes codegen_site artifacts, not "${upstream.kind}"`);
  }
  const payload = (upstream.payload ?? {}) as Record<string, unknown>;
  const meta = upstream.metadata ?? {};
  const projectId = String(payload.nativeArtifactId ?? payload.projectId ?? meta['nativeArtifactId'] ?? upstream.ref ?? '').trim();
  const contentHash = String(payload.contentHash ?? meta['contentHash'] ?? '').trim();
  if (!projectId) throw new Error('FAIL_CLOSED: codegen_site artifact does not name a CodeGen project to deploy');
  if (!contentHash) throw new Error('FAIL_CLOSED: codegen_site artifact does not pin a validated content hash to deploy');
  return { projectId, contentHash };
}

/**
 * Build the Cloudflare Pages deploy connector as a governed pipe CONSUMER of a
 * codegen_site artifact. Feed the returned PipeConnector to
 * ConnectorPipingRuntime.pipe/pipeHop; the pipe governs and audits the hop, then
 * this connector's consume hook prepares (in memory, no network) the deployment
 * plan the operator-gated executor later uploads.
 */
export function cloudflarePagesPipeConnector(config: CloudflarePipeConnectorConfig): PipeConnector {
  return {
    connectorId: config.connectorId ?? 'cloudflare-pages',
    adapterId: config.adapterId ?? 'os_terminal',
    actionKind: config.actionKind ?? 'apply',
    outputKind: 'connector_result',
    consume: ({ tenantId, upstream }) => {
      const { projectId, contentHash } = resolveDeployBinding(upstream);
      const preparedDeployment = prepareCloudflareDeploymentFromCodegen({
        tenantId,
        projectId,
        cloudflareProjectName: config.cloudflareProjectName,
        expectedContentHash: contentHash,
        branch: config.branch,
      });
      const payload: CloudflareDeploymentPlanArtifact = {
        connector: 'cloudflare-pages',
        preparedDeployment,
        live: false,
        operatorGated: true,
      };
      return {
        payload,
        metadata: {
          connector: 'cloudflare-pages',
          target: preparedDeployment.target,
          contentHash: preparedDeployment.contentHash,
          fileCount: preparedDeployment.fileCount,
          consumedProjectId: projectId,
        },
      };
    },
  };
}

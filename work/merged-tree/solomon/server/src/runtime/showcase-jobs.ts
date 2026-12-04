// THE SHOWCASE, RUNNING.
//
// A showcase is minutes of GPU per item, so the HTTP request that starts one is
// never held open waiting for it — the same shape productions already use. The
// job is accepted, runs detached, and publishes its changed state.
//
// It gets its own job store rather than riding the production stage machinery
// because a production stage carries ONE artifact and a showcase carries one per
// item. Flattening ten items into a single stage would throw away exactly the
// per-item truth this lane exists to report: which items rendered, which were
// name-only, and which refused and why.

import { randomUUID } from 'node:crypto';
import { publishTurnEvent } from './turn-feed.js';
import { renderShowcase, type ShowcaseInput, type ShowcaseTier } from './product-showcase.js';
import { produceTitanMediaArtifact } from './titan-media-production.js';
import { logger } from '../utils/logging.js';
import { basename } from 'node:path';
import { openEngineReporter, openJobReporter } from './engine-pane-reporter.js';
import { emitWorkflowAlbumChange } from './workflow-registry.js';

export type ShowcaseJobStatus = 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';

export interface ShowcaseJobItem {
  label: string;
  tier: ShowcaseTier;
  rendered: boolean;
  artifactPath?: string;
  reason?: string;
}

export interface ShowcaseJob {
  id: string;
  tenantId: string;
  merchantName: string;
  status: ShowcaseJobStatus;
  /** The plan as it read BEFORE any GPU time, kept so the operator can compare. */
  plan: string;
  toImprove: string[];
  requested: number;
  produced: number;
  failed: number;
  items: ShowcaseJobItem[];
  summary: string | null;
  createdAt: string;
  finishedAt: string | null;
}

const jobs = new Map<string, ShowcaseJob>();

export type ShowcaseRenderer = Parameters<typeof renderShowcase>[1];

export interface SubmitShowcaseInput extends ShowcaseInput {
  tenantId: string;
  frames?: number;
  width?: number;
  height?: number;
  /**
   * The conversation to narrate progress into. A render owns the GPU for minutes,
   * and those minutes were previously invisible: the turn returned "rendering now"
   * and nothing else was said until the operator went looking for the job. With
   * this set, each shot reports itself as it lands.
   */
  conversationId?: string;
}

/**
 * Accept a showcase and start it. Returns immediately with the queued job.
 *
 * The job records what it was ASKED for before it renders anything, so a job
 * that dies mid-run still shows what it was trying to do.
 */
export function submitShowcaseJob(input: SubmitShowcaseInput, renderer?: ShowcaseRenderer): ShowcaseJob {
  const job: ShowcaseJob = {
    id: `show_${randomUUID()}`,
    tenantId: input.tenantId,
    merchantName: input.merchantName,
    status: 'QUEUED',
    plan: '',
    toImprove: [],
    requested: input.items.length,
    produced: 0,
    failed: 0,
    items: [],
    summary: null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
  };
  jobs.set(job.id, job);
  if (jobs.size > 500) {
    const oldest = jobs.keys().next().value as string | undefined;
    if (oldest !== undefined && oldest !== job.id) {
      const evictedTenant = jobs.get(oldest)!.tenantId;
      jobs.delete(oldest);
      emitWorkflowAlbumChange(evictedTenant);
    }
  }

  job.status = 'RUNNING';
  emitWorkflowAlbumChange(job.tenantId);
  const jobReport = openJobReporter({ title: `${input.merchantName || 'Unnamed'} commercial`, sessionId: input.conversationId, jobId: job.id });
  const renderReport = openEngineReporter({
    engine: 'TITAN', title: `${input.merchantName || 'Unnamed'} · live commercial render`,
    parentPaneId: jobReport.paneId, sessionId: input.conversationId, suffix: job.id,
  });
  jobReport.frame(`Routing ${job.requested} shot${job.requested === 1 ? '' : 's'} to Titan.`, { jobId: job.id });
  const effectiveRenderer: ShowcaseRenderer = renderer
    ?? ((request) => produceTitanMediaArtifact({ ...request, tenantId: input.tenantId, report: renderReport } as never) as never);
  // Detached on purpose: the GPU owns the wall clock, not the caller.
  void renderShowcase(
    { merchantName: input.merchantName, items: input.items, maxItems: input.maxItems },
    effectiveRenderer,
    {
      frames: input.frames,
      width: input.width,
      height: input.height,
      // Each item lands on the job as it finishes, so a ten-item showcase is not
      // a blank screen until the last frame of the last render.
      onItem: (render) => {
        if (render.rendered && render.artifactPath) {
          renderReport.media(`/evidence-screenshots/${encodeURIComponent(basename(render.artifactPath))}`, `Rendered ${render.item.label}.`);
        } else {
          renderReport.frame(`Could not render ${render.item.label}.`, { reason: render.reason ?? 'unknown reason' });
        }
        if (input.conversationId) {
          publishTurnEvent(
            input.conversationId,
            render.rendered ? 'executed' : 'failed',
            render.rendered
              ? `Rendered ${render.item.label}`
              : `Could not render ${render.item.label}: ${render.reason ?? 'unknown reason'}`,
            { engine: 'showcase', tenantId: input.tenantId, meta: { jobId: job.id, tier: render.tier, artifactPath: render.artifactPath ?? null } },
          );
        }
        job.items.push({
          label: render.item.label,
          tier: render.tier,
          rendered: render.rendered,
          artifactPath: render.artifactPath,
          reason: render.reason,
        });
        if (render.rendered) job.produced += 1; else job.failed += 1;
        emitWorkflowAlbumChange(job.tenantId);
      },
    },
  )
    .then((result) => {
      job.plan = result.plan.summary;
      job.toImprove = result.plan.toImprove;
      job.summary = result.summary;
      job.status = result.renders.length === 0
        ? 'FAILED'
        : result.failed === 0 ? 'COMPLETE' : result.produced === 0 ? 'FAILED' : 'PARTIAL';
      job.finishedAt = new Date().toISOString();
      emitWorkflowAlbumChange(job.tenantId);
      if (input.conversationId) {
        publishTurnEvent(input.conversationId, job.status === 'FAILED' ? 'failed' : 'executed', result.summary, {
          engine: 'showcase', tenantId: input.tenantId, meta: { jobId: job.id, status: job.status, produced: job.produced, failed: job.failed },
        });
      }
      logger.info('showcase', result.summary, { jobId: job.id, produced: job.produced, failed: job.failed });
      renderReport.settle(job.status !== 'FAILED', result.summary);
      jobReport.settle(job.status !== 'FAILED', result.summary);
    })
    .catch((error) => {
      job.status = 'FAILED';
      job.summary = `The showcase run threw: ${error instanceof Error ? error.message : 'unknown'}`;
      job.finishedAt = new Date().toISOString();
      emitWorkflowAlbumChange(job.tenantId);
      if (input.conversationId) {
        publishTurnEvent(input.conversationId, 'failed', job.summary, { engine: 'showcase', tenantId: input.tenantId, meta: { jobId: job.id } });
      }
      logger.error('showcase', 'Showcase run threw', { jobId: job.id, reason: job.summary });
      renderReport.settle(false, job.summary);
      jobReport.settle(false, job.summary);
    });

  return job;
}

export function getShowcaseJob(id: string): ShowcaseJob | null {
  return jobs.get(String(id)) ?? null;
}

export function listShowcaseJobs(tenantId: string): ShowcaseJob[] {
  return [...jobs.values()]
    .filter((job) => job.tenantId === tenantId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function __resetShowcaseJobs(): void { jobs.clear(); }

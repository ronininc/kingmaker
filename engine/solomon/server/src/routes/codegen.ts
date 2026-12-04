import { Router, type Request, type Response } from 'express';
import { readFileSync } from 'node:fs';
import type { PromptSurfaceOrigin } from '../../../contracts/types.js';
import { listGovernedCodegenProjects, resolveGovernedCodegenPreviewFile, runGovernedCodeGeneration } from '../runtime/codegen-core.js';
import { groundRecreationFromTranscript } from '../runtime/recreate-site.js';
import { directCodegenBoundedRun, getCodegenBoundedRun, listCodegenBoundedRuns, startCodegenBoundedRun, stopCodegenBoundedRun } from '../runtime/codegen-bounded-pass-runtime.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { normalizeTenantId, optionalTenantId, requireTenantIdFromRequest, requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { deployCodegenProjectToCloudflare, getCloudflarePagesReadiness } from '../runtime/cloudflare-pages-deployment.js';
import { executeGooseCodegen, gooseCodegenStatus } from '../runtime/goose-codegen-adapter.js';
import { signGovernedPayload } from '../runtime/key-hierarchy.js';

export const codegenRouter = Router();

codegenRouter.get('/agent/status', (_req: Request, res: Response) => res.json({ok:true,data:gooseCodegenStatus()}));

codegenRouter.post('/agent/execute', async (req:Request,res:Response)=>{
  try {
    const body=(req.body??{}) as Record<string,unknown>;
    if(body.operatorConfirmed!==true) return res.status(409).json({ok:false,error:'CODEGEN_AGENT_OPERATOR_CONFIRMATION_REQUIRED',externalActionTaken:false});
    const session=(()=>{try{return getAuthenticatedSession(res);}catch{return null;}})();
    const tenantId=normalizeTenantId(optionalTenantId(body.tenantId)??session?.account.defaultTenantId);
    const userId=typeof body.userId==='string'&&body.userId.trim()?body.userId.trim():session?.account.id??'guest-customer';
    const projectId=String(body.projectId||'').trim(); const instruction=String(body.instruction||'').trim();
    const project=listGovernedCodegenProjects(tenantId,userId).find((item)=>item.projectId===projectId);
    if(!project) return res.status(404).json({ok:false,error:'CODEGEN_PROJECT_NOT_FOUND'});
    const signed=signGovernedPayload('audit_signing/runtime',JSON.stringify({tenantId,userId,projectId,instruction,operatorConfirmed:true}));
    const events:unknown[]=[];
    const result=await executeGooseCodegen({runId:`goose_${Date.now()}`,workspaceRoot:project.rootPath,instruction,authorized:true,sandboxReceiptId:`${signed.keyId}:${signed.signature}`,timeoutMs:Number(body.timeoutMs)||5*60_000},(event)=>{if(events.length<1000)events.push(event);});
    return res.status(result.ok?200:409).json({ok:result.ok,data:{...result,events,workspaceRoot:project.rootPath,authorityReceiptKeyId:signed.keyId,notice:'Goose edited only the selected CodeGen workspace. Re-run the canonical CodeGen validation pass before deploy.'}});
  } catch(error) { return res.status(409).json({ok:false,error:error instanceof Error?error.message:String(error)}); }
});

codegenRouter.get('/deploy/cloudflare/readiness', (_req: Request, res: Response) => {
  const readiness = getCloudflarePagesReadiness();
  return res.status(readiness.connected ? 200 : 503).json({ ok:readiness.connected, data:readiness });
});

codegenRouter.post('/projects/:projectId/deploy/cloudflare', (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tenantId = normalizeTenantId(optionalTenantId(body.tenantId) ?? session.account.defaultTenantId);
    const result = deployCodegenProjectToCloudflare({
      tenantId,
      userId:session.account.id,
      projectId:req.params.projectId,
      cloudflareProjectName:String(body.cloudflareProjectName ?? ''),
      expectedContentHash:String(body.expectedContentHash ?? ''),
      operatorConfirmed:body.operatorConfirmed === true,
      createProjectIfMissing:body.createProjectIfMissing === true,
      branch:typeof body.branch === 'string' ? body.branch : undefined,
      sessionId:typeof body.sessionId === 'string' ? body.sessionId : undefined,
    });
    return res.status(result.executed ? 200 : 202).json({ ok:true, data:result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Cloudflare deployment failed.';
    const status = /APPROVAL|HASH|NOT_VALIDATED|INVALID|OUTSIDE/.test(message) ? 409 : 502;
    return res.status(status).json({ ok:false, error:message, noAutoExecution:true });
  }
});

function normalizeSurfaceOrigin(value: unknown): PromptSurfaceOrigin {
  switch (value) {
    case 'chat':
    case 'fabrication':
    case 'codegen':
    case 'advanced_workspace':
    case 'node_capability_surface':
    case 'crm':
      return value;
    default:
      return 'codegen';
  }
}

function previewRequest(req: Request, res: Response, requestedPath?: string) {
  try {
    const session = (() => { try { return getAuthenticatedSession(res); } catch { return null; } })();
    // A browser loads index.html with the explicit preview query, then requests
    // ./styles.css, ./script.js, and local assets without repeating that query.
    // Bind those subresource requests to the authenticated session so the live
    // preview executes its JavaScript. The initial query remains supported for
    // guest/test callers, and an authenticated caller cannot override either id.
    const tenantId = session
      ? requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT })
      : requireTenantIdFromRequest(req, { includeQuery: true });
    const requestedUserId = typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : null;
    if (session && requestedUserId && requestedUserId !== session.account.id) {
      return res.status(403).json({ ok: false, error: 'USER_ACCESS_DENIED', message: 'The preview user must match the authenticated account.' });
    }
    const userId = session?.account.id ?? requestedUserId ?? 'guest-customer';
    const filePath = resolveGovernedCodegenPreviewFile({
      tenantId,
      userId,
      projectId: req.params.projectId,
      requestedPath,
    });
    // `_original.html` is UNTRUSTED third-party HTML captured during a rebuild. It
    // must never be served as active, same-origin text/html on the API origin — a
    // direct GET would execute the source's scripts against the operator's session.
    // Serve it as inert text (nosniff + sandbox CSP); the client reads it as a
    // string and renders it only inside a sandboxed srcDoc iframe.
    if (/(^|[/\\])_original\.html$/i.test(String(requestedPath ?? ''))) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
      res.setHeader('Content-Disposition', 'inline; filename="_original.txt"');
      return res.send(readFileSync(filePath, 'utf8'));
    }
    return res.sendFile(filePath);
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
}

codegenRouter.get('/preview/:projectId', (req: Request, res: Response) => previewRequest(
  req,
  res,
  typeof req.query.filePath === 'string' && req.query.filePath.trim() ? req.query.filePath : 'index.html',
));
codegenRouter.get('/preview/:projectId/:fileName', (req: Request, res: Response) => previewRequest(req, res, req.params.fileName));

codegenRouter.get('/projects', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim().length > 0
      ? req.query.userId.trim()
      : 'guest-customer';

    return res.json({
      ok: true,
      data: listGovernedCodegenProjects(tenantId, userId),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

codegenRouter.get('/bounded-runs', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim().length > 0
      ? req.query.userId.trim()
      : 'guest-customer';
    return res.json({ ok: true, data: listCodegenBoundedRuns(tenantId, userId) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

codegenRouter.get('/bounded-runs/:runId', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim().length > 0
      ? req.query.userId.trim()
      : 'guest-customer';
    return res.json({ ok: true, data: getCodegenBoundedRun(tenantId, userId, req.params.runId) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

codegenRouter.post('/bounded-runs', (req: Request, res: Response) => {
  try {
    const session = (() => {
      try { return getAuthenticatedSession(res); } catch { return null; }
    })();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tenantId = normalizeTenantId(optionalTenantId(body.tenantId) ?? session?.account.defaultTenantId);
    const userId = typeof body.userId === 'string' && body.userId.trim().length > 0
      ? body.userId.trim()
      : session?.account.id ?? 'guest-customer';
    return res.status(202).json({
      ok: true,
      data: startCodegenBoundedRun({
        tenantId,
        userId,
        prompt: typeof body.prompt === 'string' ? body.prompt : '',
        ...(typeof body.projectId === 'string' && body.projectId.trim() ? { projectId: body.projectId.trim() } : {}),
        ...(typeof body.projectName === 'string' && body.projectName.trim() ? { projectName: body.projectName.trim() } : {}),
        promptOrigin: body.promptOrigin === 'voice' ? 'voice' : 'typed',
        surfaceOrigin: normalizeSurfaceOrigin(body.surfaceOrigin),
        ...(typeof body.liveTaskId === 'string' && body.liveTaskId.trim() ? { liveTaskId:body.liveTaskId.trim() } : {}),
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

codegenRouter.post('/bounded-runs/:runId/direct', (req: Request, res: Response) => {
  try {
    const session = (() => { try { return getAuthenticatedSession(res); } catch { return null; } })();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tenantId = normalizeTenantId(optionalTenantId(body.tenantId) ?? session?.account.defaultTenantId);
    const userId = typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : session?.account.id ?? 'guest-customer';
    return res.json({ ok:true, data:directCodegenBoundedRun({
      tenantId, userId, runId:req.params.runId,
      instruction:typeof body.instruction === 'string' ? body.instruction : '',
      ...(typeof body.action === 'string' ? { action:body.action as any } : {}),
      ...(Number.isInteger(body.expectedRevision) ? { expectedRevision:Number(body.expectedRevision) } : {}),
    }) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok:false, error:normalized.code, message:normalized.message });
  }
});

codegenRouter.post('/bounded-runs/:runId/stop', (req: Request, res: Response) => {
  try {
    const session = (() => {
      try { return getAuthenticatedSession(res); } catch { return null; }
    })();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tenantId = normalizeTenantId(optionalTenantId(body.tenantId) ?? session?.account.defaultTenantId);
    const userId = typeof body.userId === 'string' && body.userId.trim().length > 0
      ? body.userId.trim()
      : session?.account.id ?? 'guest-customer';
    return res.json({ ok: true, data: stopCodegenBoundedRun(tenantId, userId, req.params.runId) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

codegenRouter.post('/execute', async (req: Request, res: Response) => {
  try {
    const session = (() => {
      try {
        return getAuthenticatedSession(res);
      } catch {
        return null;
      }
    })();
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Server-owned identity: an authenticated session pins the tenant+user; a guest is the local primary
    // tenant with a fixed guest user. A client (e.g. the System Specs button) may NOT assert its own
    // tenant/user via the body — a body tenantId that mismatches the bound tenant is refused, and body.userId
    // never overrides the session identity. This prevents a non-primary session's build from being created
    // under, or exposed as, tenant "primary" / user "owner".
    let tenantId: string;
    try {
      tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: LOCAL_PRIMARY_TENANT });
    } catch (error) {
      if (sendTenantAccessDenied(res, error)) return;
      throw error;
    }
    const userId = session?.account.id ?? 'guest-customer';
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    const isModify = typeof body.projectId === 'string' && body.projectId.trim().length > 0;
    // "rebuild https://…" typed here grounds exactly like the voice path: fetch the
    // site, measure its brand, keep the original. Only on a fresh build (not a
    // revise), and only on an explicit rebuild intent (the helper enforces that).
    const grounded = isModify ? null : await groundRecreationFromTranscript(prompt);

    const generation = await runGovernedCodeGeneration({
      tenantId,
      userId,
      prompt: grounded?.groundingSpec ? grounded.cleanedPrompt : prompt,
      ...(typeof body.projectId === 'string' && body.projectId.trim().length > 0 ? { projectId: body.projectId.trim() } : {}),
      ...(typeof body.projectName === 'string' && body.projectName.trim().length > 0 ? { projectName: body.projectName.trim() } : {}),
      ...(body.promptOrigin === 'voice' ? { promptOrigin: 'voice' as const } : { promptOrigin: 'typed' as const }),
      surfaceOrigin: normalizeSurfaceOrigin(body.surfaceOrigin),
      ...(grounded?.groundingSpec ? { groundingSpec: grounded.groundingSpec } : {}),
      ...(grounded?.originalHtml ? { originalSourceHtml: grounded.originalHtml, originalSourceUrl: grounded.sourceUrl } : {}),
    });

    return res.json({
      ok: true,
      data: generation,
      // Surface the grounding status alongside the result, exactly as the voice
      // dispatch path does: when a typed "rebuild https://…" could not fetch/measure
      // the source, grounding lands with a note but no spec, and the build fell back
      // to an ungrounded generation. Reporting only the successful generation would
      // hide that the requested source was never used.
      ...(grounded ? { grounding: { grounded: Boolean(grounded.groundingSpec), sourceUrl: grounded.sourceUrl, note: grounded.note } } : {}),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

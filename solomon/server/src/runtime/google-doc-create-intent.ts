// ── GOOGLE DOC CREATE — spoken intent → governed connector proposal ──────────
//
// "create a document in my gmail titled XYZ with the words ronin inc is the best written on it"
// means: a NEW Google Doc in the operator's Google account, title "XYZ", body "ronin inc is the
// best". "in my gmail" names the ACCOUNT, not the mail channel — this must never become a Gmail
// send. The plan is confirmFirst: the proposing turn only reads back the title and text; the
// operator's "go ahead" is what runs execute(), and execute() goes through the shared connector
// proposal → approve → execute ledger (credential, exact scope, egress grant, audit), never a
// direct provider call.

import type { RoutePlan } from './route-dispatch.js';
import { sharedConnectorOrchestrationRuntime, type ConnectorOrchestrationRuntime } from './connector-orchestration-runtime.js';

export interface GoogleDocCreateIntent {
  title: string | null;
  body: string | null;
}

const CREATE_VERB = /\b(?:create|make|start|open\s+(?:up\s+)?a\s+new|new|generate|set\s+up|write\s+up)\b/i;
const DOC_NOUN = /\b(?:google\s+)?(?:doc|docs|document)\b/i;
const CREATE_DOC = /\b(?:create|make|start|new|generate|set\s+up|write\s+up)\b[\s\S]{0,40}?\b(?:google\s+)?(?:doc|docs|document)\b/i;
// The Google ACCOUNT the doc lands in. "gmail" counts: operators say "in my gmail" for their Google account.
const GOOGLE_ANCHOR = /\b(?:google(?:\s+(?:docs?|drive|account|workspace))?|gmail|g\s*mail|drive)\b/i;
// A mutation of an EXISTING document is updateDocument's job, not a create.
const EDIT_EXISTING = /\b(?:update|edit|change|append|modify|delete|remove|rename)\b/i;

// Where a spoken title or body stops: the next clause, the account phrase, or the end.
const ACCOUNT_PHRASE = String.raw`(?:in|on|to|inside|under)\s+(?:my|our|the)\s+(?:gmail|g\s*mail|google(?:\s+(?:docs?|drive|account|workspace))?|drive)(?:\s+account)?`;
const TITLE_STOP = new RegExp(String.raw`\s+(?:with|that\s+says|which\s+says|saying|containing|and\s+(?:write|put|type|add|say)|${ACCOUNT_PHRASE})\b|[.,;!?]+\s*$|$`, 'i');
// Leftmost wins: a trailing "written on it" / "in it", a title clause that follows the text, the account phrase, or the end.
const BODY_STOP = new RegExp([
  String.raw`\s+(?:written|typed|put)\s+(?:on|in|inside|into)\s+(?:it|there|the\s+(?:doc|document|page))\b[\s\S]*$`,
  String.raw`\s+(?:in|on)\s+it[.!?]*\s*$`,
  String.raw`\s+(?:titled|called|named)\s[\s\S]*$`,
  String.raw`\s+${ACCOUNT_PHRASE}\b[\s\S]*$`,
  String.raw`[.!?]+\s*$`,
  '$',
].join('|'), 'i');
const QUOTED = String.raw`(?:"([^"]{1,50000})"|“([^”]{1,50000})”)`;

function clean(value: string): string {
  return value.trim().replace(/^["“]+|["”]+$/g, '').replace(/[.,;:!?]+$/, '').trim();
}

function extractTitle(text: string): string | null {
  const quoted = new RegExp(String.raw`\b(?:titled|called|named|(?:with\s+)?(?:the\s+|a\s+)?title(?:\s+of)?)\s*[:,]?\s*${QUOTED}`, 'i').exec(text);
  if (quoted) return clean(quoted[1] ?? quoted[2] ?? '').slice(0, 250) || null;
  const lead = /\b(?:titled|called|named|(?:with\s+)?(?:the\s+|a\s+)?title(?:\s+of)?)\s*[:,]?\s+/i.exec(text);
  if (!lead) return null;
  const rest = text.slice(lead.index + lead[0].length);
  const stop = TITLE_STOP.exec(rest);
  const title = clean(stop ? rest.slice(0, stop.index) : rest);
  return title && title.length <= 250 ? title : null;
}

function extractBody(text: string): string | null {
  const quoted = new RegExp(String.raw`\b(?:with\s+(?:the\s+)?(?:words?|text|content|body|line|sentence|phrase)(?:\s+of)?|that\s+says|which\s+says|saying|containing|and\s+(?:write|put|type|add|say))\s*[:,]?\s*${QUOTED}`, 'i').exec(text);
  if (quoted) return clean(quoted[1] ?? quoted[2] ?? '') || null;
  const lead = /\b(?:with\s+(?:the\s+)?(?:words?|text|content|body|line|sentence|phrase)(?:\s+of)?|that\s+says|which\s+says|saying|containing|and\s+(?:write|put|type|add|say))\s*[:,]?\s+/i.exec(text);
  if (!lead) return null;
  const rest = text.slice(lead.index + lead[0].length);
  const stop = BODY_STOP.exec(rest);
  const body = clean(stop ? rest.slice(0, stop.index) : rest);
  return body || null;
}

/** A create-a-new-Google-Doc request, with its title/body when spoken; null for anything else. */
export function parseGoogleDocCreateIntent(transcript: string): GoogleDocCreateIntent | null {
  const text = String(transcript ?? '').trim().replace(/[‘’]/g, "'");
  if (!text || !CREATE_VERB.test(text) || !DOC_NOUN.test(text) || !CREATE_DOC.test(text)) return null;
  if (!GOOGLE_ANCHOR.test(text)) return null;
  // Only the part BEFORE the title/body can carry an edit verb — "…with the words change is good" is text.
  const head = text.split(/\b(?:titled|called|named|with|that\s+says|saying|containing)\b/i)[0] ?? text;
  if (EDIT_EXISTING.test(head)) return null;
  return { title: extractTitle(text), body: extractBody(text) };
}

export function isGoogleDocCreateRequest(transcript: string): boolean {
  return parseGoogleDocCreateIntent(transcript) !== null;
}

/** The proposal payload the connector ledger executes (google_docs.createDocument via the Google adapter). */
export function googleDocCreatePayload(intent: { title: string; body: string | null }): Record<string, unknown> {
  return {
    providerServiceId: 'google_docs',
    providerActionId: 'createDocument',
    title: intent.title,
    ...(intent.body ? { body: intent.body } : {}),
    rollbackPlan: ['Delete the newly created document from Google Drive (it did not exist before this action).'],
  };
}

type DocCreateRuntime = Pick<ConnectorOrchestrationRuntime, 'createProposal' | 'approveProposal' | 'executeApproved'>;

/**
 * The connector-lane plan for a spoken "create a Google Doc …". Null when the transcript is not
 * one. Missing title → an ANSWER asking for it (never a guessed title, and never a slot whose
 * answer could run the write without a read-back). Otherwise a confirmFirst READY plan.
 */
export function planGoogleDocCreate(
  ctx: { tenantId: string; userId: string; transcript: string },
  runtime: DocCreateRuntime = sharedConnectorOrchestrationRuntime,
): RoutePlan | null {
  const intent = parseGoogleDocCreateIntent(ctx.transcript);
  if (!intent) return null;
  if (!intent.title) {
    return {
      kind: 'ANSWER',
      spokenKind: 'engine-report',
      spoken: 'What should the new Google Doc be titled? Say it again with the title — for example, "create a Google Doc titled Weekly Plan with the words …". Nothing was created.',
    };
  }
  const title = intent.title;
  const body = intent.body;
  const readBack = body
    ? `I'll create a new Google Doc in your Google account titled "${title}" with the text "${body}".`
    : `I'll create a new, empty Google Doc in your Google account titled "${title}".`;
  return {
    kind: 'READY',
    confirmFirst: true,
    spoken: `${readBack} Say go ahead to create it.`,
    execute: async () => {
      const proposal = runtime.createProposal({
        tenantId: ctx.tenantId,
        adapterId: 'gmail',
        actionKind: 'apply',
        naturalLanguageRequest: ctx.transcript,
        payload: googleDocCreatePayload({ title, body }),
        owner: ctx.userId,
        resources: ['authenticated operator', 'Google account connection', 'spoken title and text read back before confirmation'],
        blockers: [],
      });
      // This closure runs ONLY on the operator's spoken confirmation of the read-back above
      // (confirmFirst). That confirmation is the operatorConfirmed gate; the ledger records a
      // single-operator self-approval as such (SoD not claimed).
      const approved = runtime.approveProposal({
        tenantId: ctx.tenantId, proposalId: proposal.proposalId, operatorConfirmed: true,
        approvedBy: ctx.userId, approvalAuthMethod: 'ROOT_LOCAL',
      });
      if (approved.state !== 'APPROVED') {
        return { spoken: `I could not approve the Google Doc create (proposal ${proposal.proposalId} is ${approved.state}). Nothing was created.`, executed: false, artifactId: proposal.proposalId };
      }
      const result = await runtime.executeApproved({ tenantId: ctx.tenantId, proposalId: proposal.proposalId, operatorConfirmed: true });
      const output = ('output' in result ? result.output : null) as Record<string, unknown> | null;
      const documentUrl = typeof output?.documentUrl === 'string' ? output.documentUrl : null;
      if (result.state === 'EXECUTED' && documentUrl) {
        return {
          spoken: `Done — I created the Google Doc "${title}"${body ? ' with your text' : ''}. It's at ${documentUrl}`,
          executed: true,
          artifactId: proposal.proposalId,
          output: { documentUrl, documentId: output?.documentId ?? null, title, proposalId: proposal.proposalId },
        };
      }
      const reason = result.state === 'CONFIG_REQUIRED'
        ? 'Your Google account is not connected with a usable write credential yet — connect Google in Settings and grant Google Docs access.'
        : /scope/i.test(result.summary)
          ? 'Your Google connection does not include permission to create documents — reconnect Google and grant Google Docs (documents) access.'
          : result.summary;
      const partial = documentUrl ? ` The document was created but is incomplete: ${documentUrl}` : ' Nothing was created.';
      return { spoken: `I could not create the Google Doc. ${reason}${partial}`, executed: false, artifactId: proposal.proposalId, output: documentUrl ? { documentUrl, proposalId: proposal.proposalId } : { proposalId: proposal.proposalId } };
    },
  };
}

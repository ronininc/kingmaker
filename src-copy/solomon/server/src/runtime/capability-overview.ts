// CAPABILITY OVERVIEW — the plain, user-facing answer to "what can you do?".
//
// WHY THIS EXISTS. A capability question ("what can you do on my iPhone", "what are your tools")
// routes to the 'introspection' lane, and that lane's catch-all is the cross-layer self-ASSESSMENT /
// self-REPAIR pass — the one that speaks "Posture: BLOCKED/DEGRADED, I found N issues, here are 3
// concrete fixes…". That internal audit is honest and useful to the operator as a HEALTH report, but
// it is the wrong answer to "what can you do": the owner asked what Solomon is FOR, not what is wrong
// with it (measured 2026-10-16, phone — "what can you do on my iPhone" answered with the posture audit).
//
// So a plain capability question is answered from this deterministic overview instead, and the posture
// audit stays internal — still available to the trouble/health/limits questions that actually ask for it.
// Pure + deterministic: no model, no network, no state. It describes LANES Solomon always carries, not a
// live readiness snapshot, so it never over- or under-claims based on transient posture.

export type CapabilitySurface = 'phone' | 'desktop';

/** Which surface the question came from — "what can you do on my iPhone" is phone; default desktop. */
export function capabilitySurfaceFromTranscript(transcript: string): CapabilitySurface {
  return /\b(?:iphone|phone|mobile|on\s+(?:my|the)\s+(?:cell|handset))\b/i.test(String(transcript || '')) ? 'phone' : 'desktop';
}

/**
 * A plain-spoken description of what Kingmaker/Solomon can do for the operator. Lead with the everyday
 * jobs, then how to reach them, then the honest boundary (nothing outbound or paid runs without a
 * read-back and a go-ahead). The posture/health audit is deliberately NOT part of this answer.
 */
export function buildCapabilityOverview(opts: { surface?: CapabilitySurface } = {}): string {
  const surface = opts.surface ?? 'desktop';
  const jobs = [
    'read and work your CRM — your pipeline, contacts, deals and the day\'s situation',
    'answer questions and research with sources',
    'weigh a decision and recommend one',
    'build websites, apps and scripts, and edit the one you\'re looking at',
    'make images, video, posters and 3-D scenes',
    'draft fabrication and CAD plans',
    'track your projects and tell you where they stand',
    'look at a photo you send and tell you what\'s in it',
  ];
  const reach = surface === 'phone'
    ? 'On your iPhone you can talk to me or type, send a photo or voice note, and I answer on the spot.'
    : 'You can talk to me or type, and point me at the CRM, a site, or a project you\'re working in.';
  // A send/post/purchase CAN be run after a read-back + go-ahead. Moving money is different: the router always
  // treats a transfer as default-denied and money-moving tools are prohibited, so Solomon only PREPARES a
  // payment and hands it to the owner to finish — it never executes one. The overview must not promise more.
  // A send/post CAN be run after a read-back + go-ahead. A PURCHASE/checkout/place-order is classified PROHIBITED
  // by the effect model just like money movement, so group purchases with payments as prepare-and-hand-over —
  // the overview must not promise an action the broker always refuses.
  const boundary = 'Anything that goes outside — a send, a post — runs only after I read it back and you say go ahead. A purchase or anything that moves money I never do myself: I prepare it and hand it to you to finish.';
  return `Here\'s what I can do for you: I can ${jobs.join('; ')}. ${reach} ${boundary}`;
}

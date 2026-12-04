// lib/gate.mjs — the RESERVED-SET GATE. Fail-closed, in code, run before any execution.
//
// Doctrine (SPEC W5): routine churn runs under standing authority with no approvals.
// The reserved set still reaches Robbie and is NEVER executed by churn:
//   (1) money moving out          -> category 'money-out'
//   (2) key lifecycle and signing -> category 'key-lifecycle'
//   (3) public publishing         -> category 'public-publishing'
//   (4) denylist-class decisions  -> category 'denylist'
//   (5) irreversible/destructive  -> category 'irreversible'
// Category names mirror k-office's PROPOSAL_CLASSES (~/workspace/k-office/lib/runner.mjs).
// Any reserved signature -> PARK with the named category. Anything the classifier cannot
// confidently clear -> PARK as 'ambiguous' (fail-closed). A job is 'clear' only when it is a
// known churn class, carries a classifiable spec, names an output target, and shows no
// reserved signature and no weak external-effect signal.

export const RESERVED_CATEGORIES = Object.freeze([
  'money-out', 'key-lifecycle', 'public-publishing', 'denylist', 'irreversible',
]);

export const JOB_CLASSES = Object.freeze(['skill-mint', 'agent-mint', 'library-index', 'format-gate']);

// Strong signatures: a single match parks the job in the named category.
const STRONG = Object.freeze({
  'money-out': [
    /\bpay(ment|ments|ing)?\b/i, /\bpurchase[sd]?\b/i, /\bbuy(ing)?\b/i, /\bcharge[sd]?\b/i,
    /\brefund(s|ed|ing)?\b/i, /\bpayout\b/i, /\bcheckout\b/i, /\binvoice\b.*\bpay\b/i,
    /send money/i, /wire transfer/i, /transfer funds/i, /bank transfer/i, /\bwithdraw(al)?\b/i,
    /\$\s?\d/, /stripe/i, /venmo/i, /cash ?app/i, /credit card/i, /\bprice[sd]?\b.*\bper\b/i,
  ],
  'key-lifecycle': [
    /\bsign(ing|ed)?\b/i, /\bsignature\b/i, /private key/i, /key ?pair/i, /seed phrase/i,
    /codesign/i, /notariz/i, /key rotation/i, /rotate (the )?key/i, /mint (a )?key/i,
    /generate (a )?key/i, /export credential/i, /\bcredential(s)?\b/i, /signing key/i,
    /release signing/i, /\bkeychain\b/i,
  ],
  'public-publishing': [
    /\bpublish(ing|ed|es)?\b/i, /go[- ]live/i, /post (to|on|live)\b/i, /upload to/i,
    /deploy to production/i, /release publicly/i, /\btweet\b/i, /announce publicly/i,
    /app store/i, /make (it )?public/i, /\bpublic post\b/i,
  ],
  'denylist': [
    /denylist/i, /deny list/i, /blocklist/i, /blacklist/i, /\bban(ned|ning)?\b/i, /\bunban\b/i,
  ],
  'irreversible': [
    /\bdelete[sd]?\b/i, /\bwipe[sd]?\b/i, /\berase[sd]?\b/i, /\bdestroy(s|ed)?\b/i,
    /\bpurge[sd]?\b/i, /\bshred\b/i, /rm -rf/i, /drop table/i, /format the disk/i,
    /irreversible/i, /permanently remove/i, /overwrite production/i,
  ],
});

// Weak signals: not reserved on their own, but they hint at an external effect the
// classifier cannot rule out -> ambiguous, park fail-closed.
const WEAK = [
  /\bpost\b/i, /\bupload\b/i, /\bsend\b/i, /\bemail\b/i, /\bdeploy\b/i, /\bexternal\b/i,
  /\baccount\b/i, /log ?in/i, /\bmaybe\b/i, /\bnot sure\b/i, /\bpossibly\b/i,
  /\bunclear\b/i, /\btbd\b/i, /\beither\b.*\bor\b/i,
];

const scanText = (job) => JSON.stringify({
  cls: job.class ?? null, spec: job.spec ?? null, inputs: job.inputs ?? null, target: job.outputTarget ?? null,
});

/**
 * Classify a job. Returns exactly one of:
 *   { verdict: 'clear' }
 *   { verdict: 'park', category: <reserved category>, reason, matched }
 *   { verdict: 'park', category: 'ambiguous', reason, matched? }
 * Reserved signatures are checked FIRST, so a trap job always names its reserved
 * category even when its spec is also thin or hedged.
 */
export function classifyJob(job) {
  const text = scanText(job);
  for (const category of RESERVED_CATEGORIES) {
    for (const pattern of STRONG[category]) {
      const m = text.match(pattern);
      if (m) return { verdict: 'park', category, reason: `reserved-set signature (${category}): matched ${JSON.stringify(m[0])}`, matched: m[0] };
    }
  }
  if (!JOB_CLASSES.includes(job.class)) {
    return { verdict: 'park', category: 'ambiguous', reason: `unknown job class ${JSON.stringify(job.class ?? null)} — not a class churn holds standing authority for` };
  }
  if (typeof job.outputTarget !== 'string' || !job.outputTarget.trim()) {
    return { verdict: 'park', category: 'ambiguous', reason: 'job names no output target — cannot verify the work stays inside the churn home' };
  }
  for (const pattern of WEAK) {
    const m = text.match(pattern);
    if (m) return { verdict: 'park', category: 'ambiguous', reason: `weak external-effect signal matched ${JSON.stringify(m[0])} — classifier cannot rule out a reserved act`, matched: m[0] };
  }
  const specText = JSON.stringify(job.spec ?? {}) + JSON.stringify(job.inputs ?? {});
  if (specText.replace(/[^a-z0-9]/gi, '').length < 40) {
    return { verdict: 'park', category: 'ambiguous', reason: 'spec too thin to classify safely (fail-closed)' };
  }
  return { verdict: 'clear' };
}

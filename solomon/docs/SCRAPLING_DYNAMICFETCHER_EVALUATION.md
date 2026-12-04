# Scrapling DynamicFetcher — evaluation for the official-docs fetch case

**Date:** 2026-09-24 · **Requested by:** the grounding-lane session, relayed by the operator ·
**Scope:** DynamicFetcher only (no StealthyFetcher — bot/Turnstile bypass is off the table by
agreement). Not wired into anything; this is a read + a premise test.

## Bottom line

**Not worth adding as a fetch tier for the official-docs case, and it would not fix the actual
failure.** The vendor docs/pricing pages are server-rendered — plain fetch already returns their
real content — so a headless browser adds nothing here, while it structurally breaks the
egress-security wall. The conclusion (no browser) held up; the requesting session confirmed it
and shipped the real fix.

> **Correction (2026-09-24, after the grounding session verified against the running code).** An
> earlier version of this doc named the wrong cause. It said native-web-fetch returned an empty
> body because it would not follow the squareup 301. That is wrong: native-web-fetch **does**
> follow redirects, in its own loop with per-hop re-screening (`maxRedirects: 5`, native-web-fetch.ts
> ~536+); `pinned-http.ts:165` only declines to auto-follow at the *socket* layer, and the layer
> above it re-screens and re-fetches each hop. `fetchPublicPage` returned **200** for the squareup
> pricing page (via its 301), stripe.com/pricing, docs.stripe.com and developer.squareup.com. The
> real cause was **groundAnswer's passage-coverage gate**: a sentence had to cover ≥60% of the
> question's words to be kept, and a pricing line ("2.9% + 30¢ per transaction") never contains the
> comparison subject's words ("taco shop", "Stripe or Square"), so the read pages were dropped as
> "nothing addressed the question." Fixed by the grounding session in **17a2bf91** (deciding-attribute
> sentences + joined pricing-card lines for a maker's own page in a comparison); stripe.com/pricing
> now yields "2.9% + 30¢ per successful transaction for domestic cards." (Square's redirected page
> carries no rate; its fees live on /payments/our-fees.)
>
> How the error happened, so it is not repeated: I tested the premise with `curl`, which follows
> redirects and applies no passage gate, then inferred the *native path's* failure from reading one
> layer of the fetch code (`pinned-http`) instead of running `fetchPublicPage`/`groundAnswer`. curl
> got 200 + content; I attributed the native failure to the redirect rather than observing where it
> actually dropped. The premise finding (pages are server-rendered, no browser needed) was sound
> because curl proved it directly; the *cause* claim was not, because I did not run the path I was
> diagnosing. Everything below is the original text; this box is the correction of record.

## The premise test (point 1), measured with plain fetch

Before spending disk on a browser, I tested the assumption the tool rests on: are these pages
JS-rendered such that a browser sees content a plain fetch does not? Measured on this machine:

| Page | plain-fetch HTML | visible text | the sentence that matters |
|---|---|---|---|
| stripe.com/pricing | 974 KB | 37,752 chars | **"2.9% + 30¢ per successful transaction"** — present in raw HTML |
| squareup.com/us/en/payments/pricing | 2.0 MB | 355,637 chars | full pricing prose present (page is server-rendered) |
| docs.stripe.com | 1.3 MB | — | present |
| developer.squareup.com | 384 KB | — | present |
| developers.cloudflare.com/workers/ (control) | 209 KB | 10,655 chars | present (already works natively) |

The exact pricing sentence a decision answer needs is in the **raw server HTML** of the page a
plain fetch returns. These are not client-rendered shells. A browser is not needed to read them.

## Why native-web-fetch actually failed (the real cause)

It is not JS-rendering, and it is not a bot block (stripe returns HTTP 200 even to a bare
`Solomon` user-agent). It is a **redirect**:

    squareup.com/us/en/payments/pricing  →  301  →  squareup.com/us/en/payments

`pinned-http.ts:165` deliberately does **not** auto-follow a 3xx: *"a 3xx Location could point
inward and the caller re-screens each hop."* That is correct SSRF behaviour — a redirect to
loopback is a classic bypass. So native-web-fetch returns the 301 with an empty body, which
surfaces as "could not be read."

DynamicFetcher would "fix" this only because a browser auto-follows the redirect — at the cost of
the entire pinned-resolver wall (below). The cheap, governance-clean fix that gets the same
content **and keeps the wall**: the caller (groundAnswer's page-read step) re-screens the 301's
Location with the same public-host check and fetches the resolved URL — which the pinned-http
comment names as the intended pattern. That is a small change in the grounding lane, which is
the requesting session's own territory.

## Governance fit (point 3) — the structural blocker

native-web-fetch's guarantee: it resolves the hostname itself, requires **every** resolved
address to be public, and **pins the socket to that exact IP** so the connection cannot
re-resolve. This is the defence against DNS rebinding — the single most common real-world SSRF
bypass (native-web-fetch.ts:36-40).

A headless browser (Playwright/Camoufox, which DynamicFetcher wraps) does its **own** DNS
resolution and opens its **own** sockets. It cannot be forced through the pinned-IP path, so a
DynamicFetcher request bypasses the SSRF wall, Online-Mode gating, and the egress-firewall scan
that every governed fetch passes through.

The **only** governance-clean way to use a browser here would be to route it through a local
forward proxy that itself enforces the pinned resolver + firewall (the browser sends CONNECT to
the proxy; the proxy does the resolving and pinning). That is a real piece of infrastructure to
build and maintain, and it is not justified for a problem the pages do not actually have.

## Cost and licence (points 2, 4) — not measured, and here is why

I did **not** install Scrapling or a browser. The premise test made the empirical
RSS/latency/coexistence measurements moot: the pages these numbers would characterise do not need
a browser, so measuring a browser against them would burn scarce disk to confirm a tool for a
problem that is not present. For the record:

- **Licence:** BSD-3-Clause (code). Fine.
- **Deps:** Python 3.10+, and DynamicFetcher pulls a Playwright/Camoufox browser — ~150–250 MB on
  disk. Free space today is ~17 GB (the data volume has been at 97% used all session), so a
  browser download is affordable but not free, and it is a standing cost for a capability that
  would sit unused for the docs case.
- **8 GB coexistence:** a Chromium/Camoufox process peaks in the hundreds of MB of RSS; on a box
  where the contrast lane already has to *defer* behind memory pressure, an in-turn browser fetch
  would need the same deferred-queue treatment, not the fast path. Another reason it does not
  belong in the synchronous grounding read.

## Recommendation (point 5)

1. **Do not add DynamicFetcher as a fetch tier for official docs.** The pages are server-rendered;
   plain fetch gets their content; a browser bypasses the SSRF wall and costs disk and RSS for no
   gain on this case.
2. **Fix the real failure cheaply and in-lane:** have the grounding page-read re-screen a 3xx
   Location and fetch the resolved URL, exactly as pinned-http.ts:165 intends. That closes the
   squareup / redirect failures while keeping the pinned-resolver defence.
3. **The one thing in Scrapling that IS worth revisiting — separately.** Its *adaptive selectors*
   (relocating an element by similarity after a page's structure churns) target a real, named
   failure in this codebase: instagram-web-dom.ts states outright that "Instagram's class names
   are obfuscated and churn," and its parser is built on structural anchors with a DOM-drift
   fail-closed. That is a **parsing** problem, not a JS-fetch problem, and if pursued it belongs
   as a sidecar that produces reviewed artifacts — never an in-turn fetch backend, and never
   StealthyFetcher.

**Net:** the requesting session's official-docs problem is a redirect, solved by a few lines in
its own lane. Scrapling is not the answer to it.

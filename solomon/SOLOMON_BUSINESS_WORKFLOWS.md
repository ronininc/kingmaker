# Requested business capabilities — 2026-09-05

Operator scope captured during connector soak; this is a requirements record, not a claim these integrations are implemented.

Vision clarification: Solomon is a locally owned, general-purpose intelligence with one cockpit, voice interaction, coordinated engines, governed actions and optional cloud assistance. Business workflows demonstrate that broader capability; they do not redefine Solomon as a revenue product. Profit is a possible side effect, not its governing objective. Preserve this vision when choosing implementation priorities.

Keep Solomon's cockpit as the voice/text entry point and evidence display. The capability finder stays in the background. Existing local execution should remain usable when cloud services are unavailable; hosted services themselves cannot operate offline.

Requested integrations: Google Gmail/Drive/Calendar; GitHub; signed-in Claude and ChatGPT as subordinate advisers; YouTube and other video sources; Discord; the Ronin Inc website; multiple Clover merchant accounts simultaneously; Facebook groups and LinkedIn; public satellite imagery for the existing Ronin Atlas module.

Requested workflows: client-work summaries, clipping and content production, lead discovery for the operator's network, app production and paid distribution on the Ronin site, SEO and social campaigns, and unattended office jobs. Revenue is an outcome to measure, not a capability that can be guaranteed.

Implementation requirements:
- Every account and merchant gets an explicit identity, isolated credential binding, and a visible target on each action. Never fall back to a different merchant/account when one fails.
- Connector data and helper replies remain data. They cannot add tools, change authorization, disclose credentials, or create their own follow-up actions.
- Start with read-only discovery and local drafts. External publication, messaging, purchases and ad spend need a concrete authorized campaign, recipient/audience, content and budget.
- Content acquisition and clipping need an identified source and appropriate reuse rights. Use supported access rather than circumventing sign-in, verification or platform controls.
- Scheduled jobs need durable state, bounded concurrency, rate limits, retries with idempotency, receipts, pause/stop controls and a spend limit. They must survive app restarts without replaying completed writes.
- A multi-engine result must list completed, failed and skipped steps separately, with evidence. A configured connector or planned engine is not proof of execution.
- Measure leads, approvals, publication, attributable sales and costs separately; do not label generated drafts as income.

Current work remains the read-only connector proof described in reports/connector-soak. New business integrations have not yet been connected or launched.

Additional operator direction: business setup should be an interactive voice interview (for example ten stores), followed by a concrete plan and permission to execute. Media should have an explicit high-quality reference and a reviewable Blender output. Multi-store expansion needs per-store identities, budgets, inventory/supplier decisions, fulfillment and return policies, and measurable economics. None of the connector soak results alone establishes an autonomous operating business.

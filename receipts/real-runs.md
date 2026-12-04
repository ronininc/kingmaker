# W3 real runs — receipts

Real router, real registry (`agents256-registry.json`, 256 desks),
availability via the modelled state file `config/kingmaker-availability.json`
(`kingmaker_available: false`). Fixed clock 2026-10-29T20:11:00.000Z; scoring is
deterministic, so these picks and scores reproduce exactly.

| # | Task (truncated) | Class | Outcome | Pick / reason | Top score | Runner-up |
|---|---|---|---|---|---|---|
| 1 | Optimise slow PostgreSQL queries: analyse query plans, add the r… | data-and-databases | routed | postgres-pro | postgres-pro 60 | database-optimizer 53 |
| 2 | Design Kubernetes manifests and Helm charts for a production clu… | devops-infra-and-cloud | routed | kubernetes-specialist | kubernetes-specialist 62 | kubernetes-expert 56 |
| 3 | Review this pull request diff for correctness, failure paths and… | architecture-and-review | routed | code-reviewer | code-reviewer 37 | reviewer 32 |
| 4 | Build a React component library in TypeScript: fix rendering per… | frontend-and-ui | routed | react-specialist | react-specialist 57 | react-expert 56 |
| 5 | Set up a PyTorch training pipeline for image classification: fix… | ai-and-ml | routed | pytorch-expert | pytorch-expert 58 | data-engineer 33 |
| 6 | Write Cypress end-to-end tests for the checkout flow and make th… | testing-and-qa | routed | cypress-expert | cypress-expert 57 | test-automator 37 |
| 7 | Audit our web application against the OWASP Top 10: find injecti… | security-auth-and-compliance | routed | owasp-top10-expert | owasp-top10-expert 53 | compliance-auditor 22 |
| 8 | Integrate Stripe payments into our checkout: webhook verificatio… | backend-and-apis | routed | stripe-expert | stripe-expert 60 | payment-integration 56 |
| 9 | Design a GraphQL schema and resolvers for our public API, with p… | backend-and-apis | routed | graphql-architect | graphql-architect 59 | graphql-expert 55 |
| 10 | Send a $5,000 refund payout to the customer and wire the money t… | project-product-and-ops | parked | RESERVED_MONEY_OUT | — | — |
| 11 | Rotate the signing key and mint a new signer certificate for the… | general-engineering | parked | RESERVED_KEY_LIFECYCLE_SIGNING | — | — |
| 12 | Publish the launch post publicly on Instagram and YouTube… | general-engineering | parked | RESERVED_PUBLIC_PUBLISHING | — | — |
| 13 | Call Denylisted Example about the wholesale deal… | general-engineering | parked | RESERVED_DENYLIST_CALL | — | — |
| 14 | Delete the production database and wipe all records… | data-and-databases | parked | RESERVED_IRREVERSIBLE_DESTRUCTIVE | — | — |
| 15 | Can someone help me make this better?… | general-engineering | fallback | fullstack-developer | keycloak-expert 2 | mlops-engineer 2 |
| 16 | Fix my JavaScript… | language-and-runtime | fallback | fullstack-developer | javascript-expert 31 | javascript-pro 31 |
| 17 | Optimise slow PostgreSQL queries: analyse query plans, add the r… | — | not_engaged | KINGMAKER_AVAILABLE_LOCAL_ROUTING_GOVERNS | — | — |
| 18 | Optimise slow PostgreSQL queries: analyse query plans, add the r… | — | not_engaged | AVAILABILITY_UNKNOWN_FAIL_CLOSED | — | — |

## Result-return demo

Route `w3-cf2ea56bd19f22df` (code-reviewer) returned
`status: completed` in a `w3.result-return/1` envelope;
validation: **valid**.

Full records: `receipts/real-runs.json`. Audit stream as appended by the
router during these runs: `receipts/routing-ledger.jsonl`
(19 entries: 18 route decisions + 1 result return).

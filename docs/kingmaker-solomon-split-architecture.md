# Kingmaker / Solomon Split Architecture Doctrine

## Verdict

Kingmaker and Solomon are separate repos, separate release trains, and separate runtime identities.

The stack order (owner ruling, 2026-12-27; same order as the TSS README, "The stack, top to bottom"):

1. **Solomon** — the optional, paid layer on top of the stack. When installed, the user's request enters Solomon first, and Solomon applies the final governance to the result before the user sees it.
2. **Kingmaker** — the orchestration layer under Solomon. It runs the work, carries the Ronin skills, sends specialty jobs to the Hermes agent and OpenBot, and pins the brains.
3. **Hermes agent** and **OpenBot** — specialty levels under Kingmaker.
4. **Hands of Horus** — Kingmaker's always-on maintenance.

Solomon is the DLC governance on top of Kingmaker. Without Solomon, Kingmaker is the top of the stack and still does all the work, with the same gates: money, outbound messages, connector writes and proposals wait for the owner's word.

Inside Ronin Inc, Kingmaker is also the founder operating system that governs Ronin Inc, improves Solomon, builds patches, manages internal systems, and operates advanced founder-only capabilities.

The systems interoperate, and neither is structurally required for the other's baseline operation. Removing or never installing a layer never disables another.

**Where the code lives.** This repository holds Kingmaker. The Solomon server lives in `ronininc/TSS` (`server/`), not here. This checkout carries only Kingmaker's integration points: `lib/solomon-heartbeat.mjs` and the `SOLOMON_*` environment names in `lib/profile.mjs` and `lib/runtime.mjs`.

## Core Separation

### Solomon

Solomon is the customer-facing governed operating product.

Solomon includes:

- Customer Runtime
- CodaGen / CodeGen
- CRM
- Customer Runtime Research
- Governance Engine
- Connector Layer
- Plugin System
- Voice Runtime
- Orb Runtime
- Project / Build Queue Runtime
- Customer Executive Dashboard
- Local-first decision console

Solomon excludes:

- Fabrication Suite
- Penetration Testing Suite
- Ronin Inc internal CRM database
- Ronin Inc internal operations management
- Founder-only memory graph
- Kingmaker patch authority
- Internal revenue operations
- Internal deployment authority

Solomon must remain useful offline. Online access expands current information, but must not be required for baseline competence.

Solomon is optional and paid. When installed it sits on top of the stack and adds governance over Kingmaker's work; it does not replace Kingmaker. Without Solomon, Kingmaker is the top of the stack and does the same work alone, with the same gates.

### Kingmaker

Kingmaker is the founder operating system.

Kingmaker holds the orchestration and founder capabilities, plus the shared runtime parts it uses to do the work under Solomon:

- Ronin Inc Operations Management System
- Founder Executive OS
- Founder Memory Graph
- Decision Ledger
- Opportunity Engine
- Product Portfolio Manager
- Patch Builder
- Patch Signing / Release System
- Solomon Capability Designer
- Solomon Patch Generator
- Repository Management
- Deployment Management
- Ronin Inc CRM Database Suite
- Fabrication Suite
- Penetration Testing Suite
- Security Workspace
- Vehicle Workspace
- Infrastructure Workspace
- Revenue Dashboard
- Internal Analytics
- Internal Connector Registry
- Voice Command Operations
- Full Kingmaker Runtime
- Advanced Plugin Runtime

## Stack Order and Governance on Top

```text
User request
    │
    ▼
Solomon (optional, paid layer; governance on top)   ← when installed
    │
    ▼
Kingmaker (orchestration, skills, dispatch, brain pinning)
    │
    ├── Hermes agent (specialty)
    ├── OpenBot (specialty)
    └── Ronin skills + Brain Library
    │
    ▼
Result returns up the line → governance at the top → user
```

- A request enters at the top of what is installed: Solomon when Solomon is present, Kingmaker when it is not.
- Results come back up the line. Governance (the gates, the owner's approval, the checks) runs at the top before the user sees the result. With Solomon installed, the user never receives the pre-governance result.
- Kingmaker can still do founder work that produces governed artifacts for Solomon (patches, capability manifests, release candidates). Solomon does not need Kingmaker to function for its own baseline.
- The owner's installed stack on the Mac is one unit: Solomon sits on top when installed, `dev` starts the Solomon server as Kingmaker's backend, and `lib/solomon-heartbeat.mjs` reports Solomon liveness (`http://127.0.0.1:3301/api/health`) to the CRM.

## Relationship Model

Kingmaker does not directly mutate Solomon internals.

Kingmaker produces governed artifacts:

- Capability Proposals
- Patch Packages
- Migration Plans
- Rollback Plans
- Release Candidates
- Test Proofs
- Compatibility Manifests
- Founder Review Packets

Solomon consumes approved artifacts:

- Signed patches
- Capability manifests
- Plugin bundles
- Schema migrations
- UI registrations
- Runtime registrations

## Patch Philosophy

A Solomon patch should behave like a cog installed into an open circuit.

Before the patch:

- The surrounding infrastructure exists.
- The missing capability leaves a functional gap.
- The system remains operational but incomplete.

After the patch:

- The new capability registers itself.
- The manifest exposes what it can do.
- The database migration runs if needed.
- UI surfaces discover the feature.
- Runtime routers recognize the new capability.
- Governance policies bind to it.
- Audit logging begins immediately.

The patch should auto-mesh with the existing installed system, but only after compatibility and governance checks pass.

## Patch Package Contract

Every patch package must contain:

```json
{
  "patchId": "solomon.patch.example",
  "name": "Example Capability Patch",
  "version": "1.0.0",
  "target": "solomon",
  "minSolomonVersion": "1.0.0",
  "maxSolomonVersion": "1.x",
  "capabilitiesAdded": [],
  "capabilitiesModified": [],
  "databaseMigrations": [],
  "runtimeModules": [],
  "uiModules": [],
  "connectorScopes": [],
  "governancePolicies": [],
  "tests": [],
  "rollbackPlan": {},
  "proofs": []
}
```

## Installation Handshake

Patch install sequence:

1. Read installed Solomon manifest.
2. Read patch manifest.
3. Verify target product.
4. Verify version compatibility.
5. Verify required capabilities.
6. Verify governance policy bindings.
7. Verify migration dry-run.
8. Verify rollback path.
9. Stage patch.
10. Apply schema changes.
11. Register runtime modules.
12. Register UI modules.
13. Register connector scopes.
14. Register audit rules.
15. Run post-install tests.
16. Activate capability.
17. Emit installed proof.

If any step fails, installation must fail closed and preserve the previous working state.

## Offline Competence Rule

Solomon must never feel broken because it is offline.

Offline Solomon must still support:

- CRM access
- Local project management
- Local governance
- Local decision console
- Local voice command where available
- Local code generation where installed
- Local documents
- Local audit ledger
- Local build queues
- Local review packets

Online Solomon adds:

- Current research
- Current pricing
- Current supplier data
- Current market data
- External connector actions
- API integrations

Online mode is a capability multiplier, not a capability requirement.

## Authority Boundary

Solomon authority tiers:

- READ
- PLAN
- PREPARE
- REQUEST_APPROVAL
- EXECUTE_APPROVED

Kingmaker authority tiers:

- READ
- PLAN
- PREPARE
- REVIEW
- APPROVE_INTERNAL
- EXECUTE_INTERNAL
- GENERATE_PATCH
- RELEASE_CANDIDATE
- SIGN_RELEASE

Customer Solomon should not possess founder-level authority.

Kingmaker may possess founder authority, but it must still record proof, policy, and audit trail.

## Repository Layout

Recommended repositories (the Solomon server today lives in `ronininc/TSS`; `ronininc/solomon` is the customer product repo name if it is split out):

```text
ronininc/TSS          (Solomon server lives here today)
ronininc/solomon      (customer product repo, if split out)
ronininc/kingmaker
ronininc/solomon-patches
ronininc/solomon-plugin-registry
ronininc/ronin-infra
```

### Solomon repo (or `server/` in ronininc/TSS)

Contains:

- customer runtime
- customer CRM
- CodaGen
- governance
- connector layer
- plugin loader
- customer UI
- customer installer
- customer patch receiver

### Kingmaker repo

Contains:

- founder runtime
- Ronin Inc operations system
- advanced internal CRM
- project graph
- decision ledger
- fabrication workspace
- penetration testing workspace
- patch builder
- release manager
- deployment manager
- Solomon authority layer

### Solomon patches repo

Contains:

- versioned patch packages
- compatibility manifests
- migration scripts
- rollback plans
- proof reports

### Plugin registry repo

Contains:

- approved customer plugins
- internal plugins
- metadata
- scope declarations
- governance policy bindings

## Full Competence Appearance

The user interface must not expose missing infrastructure as incompetence.

Bad behavior:

```text
I cannot do that.
```

Better behavior:

```text
Local analysis is complete.
Current confidence: 81%.
Internet acquisition can raise confidence by checking live supplier data.
Would you like me to queue that research?
```

Bad behavior:

```text
Feature not available.
```

Better behavior:

```text
This system does not currently have the fabrication module installed.
I can prepare a fabrication-ready packet or request the patch if you have authority.
```

Bad behavior:

```text
I need Kingmaker.
```

Better behavior:

```text
This Solomon installation can complete the customer-safe portion locally.
Founder-only upgrade work requires Kingmaker authority.
```

## Final Operating Principle

Solomon is the reliable customer engine.

Kingmaker is the sovereign founder command system.

Patches are the bridge.

Governance is the lock.

Manifests are the language.

Proof is the trust layer.

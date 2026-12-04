# Digital Twin Engine

## Purpose

The Digital Twin Engine is the primary interface abstraction for Solomon. Instead of forcing the user to navigate a dashboard, the system resolves intent to a canonical operating object, then renders the appropriate workspace for that object.

## Architecture

1. Conversation resolves intent.
2. Intent resolves an entity.
3. The entity resolves to a Twin.
4. The Twin renders the correct workspace.
5. Evidence, research, governance, and activity remain attached to the Twin.

## Twin Lifecycle

A Twin moves through a governed lifecycle:

- DRAFT
- PLANNING
- RESEARCHING
- ARCHITECTING
- BUILDING
- TESTING
- READY_FOR_REVIEW
- DEPLOYED
- MAINTENANCE
- ARCHIVED
- QUARANTINED

## Twin Registry

The engine stores local Twin records for persistence and restore. The first supported Twin is PROJECT.

## Intent Routing

Intent routing is deterministic and conservative. If the intent contains project language, the engine routes to a PROJECT Twin. Reserved future Twin types are explicitly returned as deferred rather than fabricated.

## Project Twin

The Project Twin is the first complete production Twin implementation. It carries:

- lifecycle state
- evidence attachments
- screenshot metadata
- build tree
- requirements
- artifacts
- activity timeline
- export summary

## Evidence Attachment

Evidence is attached directly to the Twin so that restore and export do not require re-running research.

## Screenshot Attachment

Screenshot metadata is conservative and truthful:

- CAPTURED
- NOT_CAPTURED
- FAILED
- UNSUPPORTED

## Activity Timeline

An Activity Timeline is persisted for each Twin so the user can see what happened and when.

## Persistence and Restore

A Twin can be saved and restored from local storage without re-running research.

## Export

A Twin can export a compact summary for handoff, audit, or continuity.

## Reserved Twin Types

The following Twin types are reserved and must remain deferred until explicitly implemented:

- MERCHANT
- ORGANIZATION
- COMMUNICATION
- MEETING
- DECISION
- TASK
- CREDENTIAL
- FINANCIAL
- FABRICATION
- DEPLOYMENT

Merchant Twin, Operations Command, and GMF remain deferred for this pass.

## Runtime Integration Status

The existing Project Twin runtime and evaluate route now bridge to the Digital Twin Engine foundation for create/restore/export flows, deterministic project command routing, and evidence/screenshot attachment where safe.

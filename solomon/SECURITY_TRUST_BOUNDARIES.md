## Solomon CRM Security Trust Boundaries and Threat Model

### Default posture
- Local-only inference and local-only processing are the default runtime posture.
- External network access is denied by default.
- Only explicitly approved outbound channels may cross the local trust boundary.
- Missing policy, key material, audit integrity, or authentication state fails closed.

### Trust boundaries
- Users
  - Untrusted input origin.
  - May submit text, uploads, onboarding data, imports, and authenticated requests.
- Admin and privileged staff
  - Higher-risk actors because they can change configuration, account state, and operational policy.
  - Actions require explicit authentication, server-side authorization, and immutable audit records.
- Devices
  - User workstations are semi-trusted.
  - Local files, cached state, and installed runtimes may be compromised.
- API/runtime process
  - Trusted to enforce policy, validate input, sign sessions, and maintain append-only audit state.
  - Must not rely on frontend secrecy.
- Database
  - Sensitive persistence boundary for account, business, audit, and execution data.
  - Compromise must not expose sealed secrets or signing keys.
- Backups
  - High-value data concentration boundary.
  - Must remain encrypted and restore-restricted.
- Model runtime
  - Constrained local-only inference boundary.
  - Must not gain arbitrary file or secret access beyond explicit data passed into reasoning.
- File uploads
  - Untrusted content boundary.
  - Parser errors, malformed formats, and hostile payloads must fail closed.
- Logs and audit
  - Sensitive operational telemetry boundary.
  - Must avoid secret leakage and support tamper-evident verification.
- Internal services
  - CRM enrichment, file handling, auth, and operational subsystems are separate trust domains even when co-hosted.

### Principal threat categories
- Credential theft
  - Password guessing, session token replay, secret leakage in config or logs.
- Privilege escalation
  - Support/operator/merchant users reaching admin-only actions through implicit inheritance or route drift.
- Data exfiltration
  - External AI/API calls, webhook drift, plaintext transport, unsafe exports, compromised backups.
- Tampering
  - Audit log mutation, replay chain breakage, config edits without evidence, state corruption.
- Upload abuse
  - Malformed documents, parser-triggered crashes, dev-tree junk import, sensitive file over-ingestion.
- Local compromise
  - Installed runtime, cached model files, temp artifacts, or device-local storage accessed by other software.
- Service overreach
  - Model runtime or connector adapters reading arbitrary secrets or calling unapproved destinations.

### Required controls
- Authentication
  - Strong passwords, rate limiting, lockouts, revocation-capable server-side sessions, optional MFA for privileged roles.
- Authorization
  - Explicit least-privilege RBAC with no implicit inheritance.
- Key separation
  - Distinct domains for database encryption, file/blob encryption, transport certificates, session signing, audit signing, and backup encryption.
- Audit protection
  - Append-only event recording with chained hashes and signed integrity verification.
- Network control
  - Deny-by-default outbound policy, localhost-only inference, TLS required for approved external channels.
- Data minimization
  - Only operationally necessary data retained.
- Learning isolation
  - Only privacy-stripped derived signals can move into learning stores after review.

### Current implementation targets in this repo
- Session signing key: `session_signing/runtime`
- Audit signing key: `audit_signing/runtime`
- File/blob encryption key: `file_blob_encryption/runtime`
- Backup encryption key: `backup_encryption/runtime`
- Transport certificate authority key: `transport_certificates/runtime`
- Database encryption root key material: `database_encryption/runtime`

### Security failure rule
- If authentication, authorization, audit verification, policy verification, key access, parser integrity, or outbound approval cannot be proven, Solomon must block the action and emit a fail-closed error.

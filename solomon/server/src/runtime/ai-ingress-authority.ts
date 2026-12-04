import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { resolveAuthenticatedSession, type AuthenticatedSession } from '../storage/auth-accounts.js';
import {
  sharedConnectorPermissionGrantRuntime,
  type ConnectorPermissionGrantRuntime,
  type PermissionGrant,
  type PermissionGrantScope,
} from './connector-permission-grants.js';
import { listDeviceProfiles, type SolomonDeviceProfile } from './device-ecosystem.js';

const ADMIN_ROLES = new Set(['ROOT', 'OWNER', 'ADMIN']);
const TOKEN_PREFIX = 'solai1';
const MAX_AUTHORITY_TTL_MS = 60_000;
const DEFAULT_AUTHORITY_TTL_MS = 30_000;
const MAX_SPEAKER_PROOF_AGE_MS = 15_000;
const REQUEST_NONCE_REPLAY_WINDOW_MS = 5 * 60_000;
const MAX_ACTIVE_RECORDS = 1_000;
const SPEAKER_ATTESTATION_PREFIX = 'solspk1';

export interface AiIngressSpeakerDecisionProof {
  source: 'PACKAGED_SPEAKER_CONSISTENCY_GATE';
  decisionId: string;
  speakerSessionId: string;
  capturedAt: string;
  accepted: true;
  embeddingAvailable: true;
  reason: 'enrolled_addressed_speaker' | 'addressed_speaker';
  similarity: number;
  rawAudioStored: false;
}

export interface DeviceEnrollmentCredential {
  enrollmentId: string;
  tenantId: string;
  deviceId: string;
  accountId: string;
  credentialSecret: string;
  enrolledAt: string;
  localEnrollmentProof: true;
  hardwareAttestationProven: false;
  credentialSecretReturnedOnce: true;
  disclosure: string;
}

export interface AiIngressChallenge {
  challengeId: string;
  tenantId: string;
  accountId: string;
  sessionId: string;
  deviceId: string;
  enrollmentId: string;
  connectorId: string;
  requestedScope: PermissionGrantScope;
  grantId: string;
  requestNonce: string;
  challengeNonce: string;
  issuedAt: string;
  expiresAt: string;
}

export interface DeclaredAiIngressRequest {
  declaredAiAgent: true;
  agentId: string;
  tenantId: string;
  deviceId: string;
  connectorId: string;
  requestedScope: PermissionGrantScope;
  grantId: string;
  requestNonce: string;
}

export interface AiIngressAuthorityDecision {
  ingressAllowed: boolean;
  status: 'AUTHORIZED' | 'BLOCKED' | 'OUT_OF_SCOPE';
  reasonCode: string;
  authorityReceiptId: string | null;
  factors: {
    approvedConnectorCapability: boolean;
    enrolledDevicePossession: boolean;
    authenticatedAdminSession: boolean;
    freshVoiceAuthorization: boolean;
  };
  voiceIsSoleAuthority: false;
  actionExecutionAuthorized: false;
  downstreamGovernanceRequired: true;
  rawAudioStored: false;
  undeclaredAiDetectionClaimed: false;
  disclosure: string;
}

interface StoredDeviceEnrollment {
  enrollmentId: string;
  tenantId: string;
  deviceId: string;
  accountId: string;
  credentialKey: Buffer;
  enrolledAt: number;
  revokedAt: number | null;
}

interface StoredChallenge extends AiIngressChallenge {
  expiresAtMs: number;
  consumedAt: number | null;
}

interface VoiceAuthorityClaims {
  version: 1;
  tokenId: string;
  tenantId: string;
  accountId: string;
  sessionId: string;
  deviceId: string;
  enrollmentId: string;
  connectorId: string;
  requestedScope: PermissionGrantScope;
  grantId: string;
  requestNonce: string;
  challengeId: string;
  transcriptHash: string;
  speakerDecisionId: string;
  issuedAt: string;
  expiresAt: string;
  declaredAiIngressOnly: true;
}

interface RuntimeDependencies {
  permissionRuntime?: ConnectorPermissionGrantRuntime;
  resolveSession?: (token: string | null | undefined) => AuthenticatedSession | null;
  listDevices?: (tenantId: string) => SolomonDeviceProfile[];
  nowMs?: () => number;
  authorityTtlMs?: number;
  signingKey?: Buffer;
  /** Separate key held by the trusted local speaker-decision bridge. */
  speakerAttestationKey?: Buffer;
}

function required(value: string, label: string, maxLength = 512): string {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > maxLength) {
    throw new Error(`FAIL_CLOSED:${label.toUpperCase()}_INVALID`);
  }
  return normalized;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function hmacHex(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

function equalHex(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function canonicalChallenge(challenge: AiIngressChallenge): string {
  return JSON.stringify({
    challengeId: challenge.challengeId,
    tenantId: challenge.tenantId,
    accountId: challenge.accountId,
    sessionId: challenge.sessionId,
    deviceId: challenge.deviceId,
    enrollmentId: challenge.enrollmentId,
    connectorId: challenge.connectorId,
    requestedScope: challenge.requestedScope,
    grantId: challenge.grantId,
    requestNonce: challenge.requestNonce,
    challengeNonce: challenge.challengeNonce,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
  });
}

/** Device-side helper. The enrollment secret is never accepted as ingress authority by itself. */
export function createDeviceChallengeResponse(
  credentialSecret: string,
  challenge: AiIngressChallenge,
): string {
  const secret = required(credentialSecret, 'device_credential_secret', 256);
  return hmacHex(sha256(secret), canonicalChallenge(challenge));
}

/**
 * Trusted local bridge helper. Only the packaged speaker-decision process may
 * receive this key; no HTTP input or caller-supplied decision is trusted.
 */
export function createSpeakerDecisionAttestation(
  speakerAttestationKey: Buffer,
  decision: AiIngressSpeakerDecisionProof,
): string {
  if (speakerAttestationKey.length < 32) throw new Error('FAIL_CLOSED:SPEAKER_ATTESTATION_KEY_TOO_SHORT');
  const payload = Buffer.from(JSON.stringify(decision), 'utf8').toString('base64url');
  return `${SPEAKER_ATTESTATION_PREFIX}.${payload}.${hmacHex(speakerAttestationKey, payload)}`;
}

function blocked(reasonCode: string, factors: Partial<AiIngressAuthorityDecision['factors']> = {}): AiIngressAuthorityDecision {
  return {
    ingressAllowed: false,
    status: 'BLOCKED',
    reasonCode,
    authorityReceiptId: null,
    factors: {
      approvedConnectorCapability: factors.approvedConnectorCapability === true,
      enrolledDevicePossession: factors.enrolledDevicePossession === true,
      authenticatedAdminSession: factors.authenticatedAdminSession === true,
      freshVoiceAuthorization: factors.freshVoiceAuthorization === true,
    },
    voiceIsSoleAuthority: false,
    actionExecutionAuthorized: false,
    downstreamGovernanceRequired: true,
    rawAudioStored: false,
    undeclaredAiDetectionClaimed: false,
    disclosure: 'Declared AI ingress is denied unless every bound factor passes. This gate does not identify AI from arbitrary network traffic and does not authorize downstream connector execution.',
  };
}

export class AiIngressAuthorityRuntime {
  private readonly permissionRuntime: ConnectorPermissionGrantRuntime;
  private readonly resolveSession: RuntimeDependencies['resolveSession'];
  private readonly listDevices: RuntimeDependencies['listDevices'];
  private readonly nowMs: () => number;
  private readonly authorityTtlMs: number;
  private readonly signingKey: Buffer;
  private readonly speakerAttestationKey: Buffer | null;
  private readonly enrollments = new Map<string, StoredDeviceEnrollment>();
  private readonly challenges = new Map<string, StoredChallenge>();
  private readonly consumedTokenIds = new Map<string, number>();
  private readonly consumedSpeakerDecisionIds = new Map<string, number>();
  private readonly usedRequestNonces = new Map<string, number>();

  constructor(dependencies: RuntimeDependencies = {}) {
    this.permissionRuntime = dependencies.permissionRuntime ?? sharedConnectorPermissionGrantRuntime;
    this.resolveSession = dependencies.resolveSession ?? resolveAuthenticatedSession;
    this.listDevices = dependencies.listDevices ?? listDeviceProfiles;
    this.nowMs = dependencies.nowMs ?? Date.now;
    this.authorityTtlMs = dependencies.authorityTtlMs ?? DEFAULT_AUTHORITY_TTL_MS;
    this.signingKey = dependencies.signingKey ?? randomBytes(32);
    this.speakerAttestationKey = dependencies.speakerAttestationKey ?? null;
    if (!Number.isInteger(this.authorityTtlMs)
      || this.authorityTtlMs < 1_000
      || this.authorityTtlMs > MAX_AUTHORITY_TTL_MS) {
      throw new Error(`FAIL_CLOSED:AI_AUTHORITY_TTL_MUST_BE_1000_TO_${MAX_AUTHORITY_TTL_MS}`);
    }
    if (this.signingKey.length < 32) throw new Error('FAIL_CLOSED:AI_AUTHORITY_SIGNING_KEY_TOO_SHORT');
    if (this.speakerAttestationKey && this.speakerAttestationKey.length < 32) {
      throw new Error('FAIL_CLOSED:SPEAKER_ATTESTATION_KEY_TOO_SHORT');
    }
  }

  getReadiness(): {
    readyToIssueAuthority: boolean;
    trustedSpeakerAttestationConfigured: boolean;
    persistenceMode: 'RUNTIME_EPHEMERAL_FAILS_CLOSED_ON_RESTART';
    authorityTokensSurviveRestart: false;
    deviceEnrollmentsSurviveRestart: false;
    hardwareAttestationProven: false;
    blockers: string[];
  } {
    const speakerConfigured = this.speakerAttestationKey !== null;
    return {
      readyToIssueAuthority: speakerConfigured,
      trustedSpeakerAttestationConfigured: speakerConfigured,
      persistenceMode: 'RUNTIME_EPHEMERAL_FAILS_CLOSED_ON_RESTART',
      authorityTokensSurviveRestart: false,
      deviceEnrollmentsSurviveRestart: false,
      hardwareAttestationProven: false,
      blockers: speakerConfigured ? [] : ['TRUSTED_SPEAKER_ATTESTATION_NOT_CONFIGURED'],
    };
  }

  private prune(): void {
    const current = this.nowMs();
    for (const [id, challenge] of this.challenges) {
      if (challenge.expiresAtMs <= current || challenge.consumedAt !== null) this.challenges.delete(id);
    }
    for (const [id, expiresAt] of this.consumedTokenIds) {
      if (expiresAt <= current) this.consumedTokenIds.delete(id);
    }
    for (const [id, expiresAt] of this.consumedSpeakerDecisionIds) {
      if (expiresAt <= current) this.consumedSpeakerDecisionIds.delete(id);
    }
    for (const [id, expiresAt] of this.usedRequestNonces) {
      if (expiresAt <= current) this.usedRequestNonces.delete(id);
    }
    for (const [id, enrollment] of this.enrollments) {
      if (enrollment.revokedAt !== null) this.enrollments.delete(id);
    }
    if (this.challenges.size >= MAX_ACTIVE_RECORDS) throw new Error('FAIL_CLOSED:AI_INGRESS_CHALLENGE_CAPACITY');
    if (this.enrollments.size >= MAX_ACTIVE_RECORDS) throw new Error('FAIL_CLOSED:AI_DEVICE_ENROLLMENT_CAPACITY');
  }

  private adminSession(sessionToken: string, tenantId: string): AuthenticatedSession {
    const session = this.resolveSession?.(sessionToken);
    if (!session
      || session.account.accountStatus !== 'ACTIVE'
      || session.account.entitlementState !== 'ACTIVE'
      || !ADMIN_ROLES.has(session.account.role)
      || session.account.defaultTenantId !== tenantId) {
      throw new Error('FAIL_CLOSED:AUTHENTICATED_TENANT_ADMIN_REQUIRED');
    }
    return session;
  }

  private activeGrant(
    tenantId: string,
    connectorId: string,
    requestedScope: PermissionGrantScope,
    grantId: string,
  ): PermissionGrant {
    const grant = this.permissionRuntime.get(grantId, tenantId);
    const check = this.permissionRuntime.check({ tenantId, connectorId, requestedScope });
    if (!grant
      || grant.status !== 'granted'
      || grant.connectorId !== connectorId
      || grant.requestedScope !== requestedScope
      || !check.granted
      || check.grant?.grantId !== grantId) {
      throw new Error('FAIL_CLOSED:APPROVED_CONNECTOR_CAPABILITY_REQUIRED');
    }
    return grant;
  }

  private activeEnrollment(enrollmentId: string, tenantId: string, deviceId: string, accountId: string): StoredDeviceEnrollment {
    const enrollment = this.enrollments.get(enrollmentId);
    const profileExists = this.listDevices?.(tenantId).some((device) => device.deviceId === deviceId) === true;
    if (!enrollment
      || enrollment.revokedAt !== null
      || enrollment.tenantId !== tenantId
      || enrollment.deviceId !== deviceId
      || enrollment.accountId !== accountId
      || !profileExists) {
      throw new Error('FAIL_CLOSED:ENROLLED_DEVICE_PROOF_REQUIRED');
    }
    return enrollment;
  }

  enrollDevice(input: { sessionToken: string; tenantId: string; deviceId: string }): DeviceEnrollmentCredential {
    this.prune();
    const tenantId = required(input.tenantId, 'tenant_id');
    const deviceId = required(input.deviceId, 'device_id');
    const session = this.adminSession(input.sessionToken, tenantId);
    const profile = this.listDevices?.(tenantId).find((device) => device.deviceId === deviceId);
    if (!profile) throw new Error('FAIL_CLOSED:DEVICE_PROFILE_NOT_FOUND');
    const existing = [...this.enrollments.values()].find((entry) => (
      entry.tenantId === tenantId
      && entry.deviceId === deviceId
      && entry.accountId === session.account.id
      && entry.revokedAt === null
    ));
    if (existing) existing.revokedAt = this.nowMs();

    const credentialSecret = randomBytes(32).toString('base64url');
    const enrollment: StoredDeviceEnrollment = {
      enrollmentId: randomUUID(),
      tenantId,
      deviceId,
      accountId: session.account.id,
      credentialKey: sha256(credentialSecret),
      enrolledAt: this.nowMs(),
      revokedAt: null,
    };
    this.enrollments.set(enrollment.enrollmentId, enrollment);
    return {
      enrollmentId: enrollment.enrollmentId,
      tenantId,
      deviceId,
      accountId: enrollment.accountId,
      credentialSecret,
      enrolledAt: new Date(enrollment.enrolledAt).toISOString(),
      localEnrollmentProof: true,
      hardwareAttestationProven: false,
      credentialSecretReturnedOnce: true,
      disclosure: 'This proves local admin enrollment and challenge-secret possession for an existing Solomon device profile. It does not claim TPM, Secure Enclave, or other hardware attestation.',
    };
  }

  revokeDeviceEnrollment(input: { sessionToken: string; tenantId: string; enrollmentId: string }): void {
    const tenantId = required(input.tenantId, 'tenant_id');
    const session = this.adminSession(input.sessionToken, tenantId);
    const enrollment = this.enrollments.get(required(input.enrollmentId, 'enrollment_id'));
    if (!enrollment || enrollment.tenantId !== tenantId || enrollment.accountId !== session.account.id) {
      throw new Error('FAIL_CLOSED:DEVICE_ENROLLMENT_NOT_FOUND');
    }
    enrollment.revokedAt = this.nowMs();
  }

  createChallenge(input: {
    sessionToken: string;
    tenantId: string;
    deviceId: string;
    enrollmentId: string;
    connectorId: string;
    requestedScope: PermissionGrantScope;
    grantId: string;
    requestNonce: string;
  }): AiIngressChallenge {
    this.prune();
    const tenantId = required(input.tenantId, 'tenant_id');
    const deviceId = required(input.deviceId, 'device_id');
    const connectorId = required(input.connectorId, 'connector_id');
    const grantId = required(input.grantId, 'grant_id');
    const requestNonce = required(input.requestNonce, 'request_nonce');
    if (requestNonce.length < 16) throw new Error('FAIL_CLOSED:REQUEST_NONCE_TOO_SHORT');
    const session = this.adminSession(input.sessionToken, tenantId);
    this.activeGrant(tenantId, connectorId, input.requestedScope, grantId);
    this.activeEnrollment(input.enrollmentId, tenantId, deviceId, session.account.id);
    const nonceKey = `${tenantId}\0${session.account.id}\0${requestNonce}`;
    if (this.usedRequestNonces.has(nonceKey)) {
      throw new Error('FAIL_CLOSED:REQUEST_NONCE_REPLAYED');
    }
    const issuedAtMs = this.nowMs();
    const challenge: StoredChallenge = {
      challengeId: randomUUID(),
      tenantId,
      accountId: session.account.id,
      sessionId: session.sessionId,
      deviceId,
      enrollmentId: input.enrollmentId,
      connectorId,
      requestedScope: input.requestedScope,
      grantId,
      requestNonce,
      challengeNonce: randomBytes(24).toString('base64url'),
      issuedAt: new Date(issuedAtMs).toISOString(),
      expiresAt: new Date(issuedAtMs + this.authorityTtlMs).toISOString(),
      expiresAtMs: issuedAtMs + this.authorityTtlMs,
      consumedAt: null,
    };
    this.challenges.set(challenge.challengeId, challenge);
    this.usedRequestNonces.set(nonceKey, issuedAtMs + REQUEST_NONCE_REPLAY_WINDOW_MS);
    const { expiresAtMs: _expiresAtMs, consumedAt: _consumedAt, ...publicChallenge } = challenge;
    return publicChallenge;
  }

  issueVoiceAuthorization(input: {
    sessionToken: string;
    challengeId: string;
    deviceResponse: string;
    reviewedTranscriptHash: string;
    reviewedTranscriptConfirmed: true;
    speakerAttestation: string;
  }): string {
    this.prune();
    const challenge = this.challenges.get(required(input.challengeId, 'challenge_id'));
    if (!challenge || challenge.consumedAt !== null || challenge.expiresAtMs <= this.nowMs()) {
      throw new Error('FAIL_CLOSED:AI_INGRESS_CHALLENGE_EXPIRED_OR_USED');
    }
    // A challenge is one-use even when a presented device/speaker factor is bad.
    challenge.consumedAt = this.nowMs();
    const session = this.adminSession(input.sessionToken, challenge.tenantId);
    if (session.sessionId !== challenge.sessionId || session.account.id !== challenge.accountId) {
      throw new Error('FAIL_CLOSED:AI_INGRESS_SESSION_BINDING_MISMATCH');
    }
    this.activeGrant(challenge.tenantId, challenge.connectorId, challenge.requestedScope, challenge.grantId);
    const enrollment = this.activeEnrollment(
      challenge.enrollmentId,
      challenge.tenantId,
      challenge.deviceId,
      challenge.accountId,
    );
    const expectedDeviceResponse = hmacHex(enrollment.credentialKey, canonicalChallenge(challenge));
    if (!equalHex(expectedDeviceResponse, required(input.deviceResponse, 'device_response'))) {
      throw new Error('FAIL_CLOSED:DEVICE_CHALLENGE_RESPONSE_INVALID');
    }
    if (input.reviewedTranscriptConfirmed !== true) {
      throw new Error('FAIL_CLOSED:REVIEWED_VOICE_AUTHORIZATION_REQUIRED');
    }
    const transcriptHash = required(input.reviewedTranscriptHash, 'reviewed_transcript_hash');
    if (!/^perm_[a-f0-9]{8}_\d+$/i.test(transcriptHash)) {
      throw new Error('FAIL_CLOSED:REVIEWED_TRANSCRIPT_HASH_INVALID');
    }
    if (!this.speakerAttestationKey) {
      throw new Error('FAIL_CLOSED:TRUSTED_SPEAKER_ATTESTATION_NOT_CONFIGURED');
    }
    const speakerParts = required(input.speakerAttestation, 'speaker_attestation', 8_192).split('.');
    if (speakerParts.length !== 3 || speakerParts[0] !== SPEAKER_ATTESTATION_PREFIX) {
      throw new Error('FAIL_CLOSED:TRUSTED_SPEAKER_ATTESTATION_INVALID');
    }
    const [, speakerPayload, speakerSignature] = speakerParts;
    if (!equalHex(hmacHex(this.speakerAttestationKey, speakerPayload), speakerSignature)) {
      throw new Error('FAIL_CLOSED:TRUSTED_SPEAKER_ATTESTATION_INVALID');
    }
    let speaker: AiIngressSpeakerDecisionProof;
    try {
      speaker = JSON.parse(Buffer.from(speakerPayload, 'base64url').toString('utf8')) as AiIngressSpeakerDecisionProof;
    } catch {
      throw new Error('FAIL_CLOSED:TRUSTED_SPEAKER_ATTESTATION_INVALID');
    }
    const speakerCapturedAt = Date.parse(speaker?.capturedAt ?? '');
    const speakerAgeMs = this.nowMs() - speakerCapturedAt;
    if (!speaker
      || speaker.source !== 'PACKAGED_SPEAKER_CONSISTENCY_GATE'
      || speaker.accepted !== true
      || speaker.embeddingAvailable !== true
      || !['enrolled_addressed_speaker', 'addressed_speaker'].includes(speaker.reason)
      || !Number.isFinite(speaker.similarity)
      || speaker.similarity < 0.5
      || speaker.rawAudioStored !== false
      || !required(speaker.decisionId, 'speaker_decision_id')
      || !required(speaker.speakerSessionId, 'speaker_session_id')
      || !Number.isFinite(speakerCapturedAt)
      || speakerAgeMs < 0
      || speakerAgeMs > MAX_SPEAKER_PROOF_AGE_MS) {
      throw new Error('FAIL_CLOSED:FRESH_NON_FALLBACK_SPEAKER_PROOF_REQUIRED');
    }
    if (this.consumedSpeakerDecisionIds.has(speaker.decisionId)) {
      throw new Error('FAIL_CLOSED:SPEAKER_PROOF_ALREADY_USED');
    }
    const tokenId = randomUUID();
    const claims: VoiceAuthorityClaims = {
      version: 1,
      tokenId,
      tenantId: challenge.tenantId,
      accountId: challenge.accountId,
      sessionId: challenge.sessionId,
      deviceId: challenge.deviceId,
      enrollmentId: challenge.enrollmentId,
      connectorId: challenge.connectorId,
      requestedScope: challenge.requestedScope,
      grantId: challenge.grantId,
      requestNonce: challenge.requestNonce,
      challengeId: challenge.challengeId,
      transcriptHash,
      speakerDecisionId: speaker.decisionId,
      issuedAt: new Date(this.nowMs()).toISOString(),
      expiresAt: new Date(Math.min(challenge.expiresAtMs, this.nowMs() + this.authorityTtlMs)).toISOString(),
      declaredAiIngressOnly: true,
    };
    this.consumedSpeakerDecisionIds.set(
      speaker.decisionId,
      Math.max(Date.parse(claims.expiresAt), speakerCapturedAt + MAX_SPEAKER_PROOF_AGE_MS),
    );
    const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    return `${TOKEN_PREFIX}.${payload}.${hmacHex(this.signingKey, payload)}`;
  }

  private parseToken(token: string): VoiceAuthorityClaims {
    const parts = required(token, 'voice_authorization_token', 8_192).split('.');
    if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) throw new Error('VOICE_AUTHORIZATION_INVALID');
    const [, payload, signature] = parts;
    if (!equalHex(hmacHex(this.signingKey, payload), signature)) throw new Error('VOICE_AUTHORIZATION_INVALID');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as VoiceAuthorityClaims;
    if (claims.version !== 1
      || claims.declaredAiIngressOnly !== true
      || !claims.tokenId
      || !claims.tenantId
      || !claims.accountId
      || !claims.sessionId
      || !claims.deviceId
      || !claims.enrollmentId
      || !claims.connectorId
      || !claims.requestedScope
      || !claims.grantId
      || !claims.requestNonce
      || !claims.challengeId
      || !claims.transcriptHash
      || !claims.speakerDecisionId
      || !claims.issuedAt
      || !claims.expiresAt) {
      throw new Error('VOICE_AUTHORIZATION_INVALID');
    }
    return claims;
  }

  authorizeDeclaredAiIngress(input: {
    sessionToken: string;
    voiceAuthorizationToken?: string | null;
    request: DeclaredAiIngressRequest | (Omit<DeclaredAiIngressRequest, 'declaredAiAgent'> & { declaredAiAgent: false });
  }): AiIngressAuthorityDecision {
    this.prune();
    if (input.request.declaredAiAgent !== true) {
      return {
        ...blocked('NOT_DECLARED_AI_INGRESS'),
        status: 'OUT_OF_SCOPE',
      };
    }
    if (!input.voiceAuthorizationToken?.trim()) return blocked('VOICE_AUTHORIZATION_REQUIRED');
    let claims: VoiceAuthorityClaims;
    try {
      claims = this.parseToken(input.voiceAuthorizationToken);
    } catch {
      return blocked('VOICE_AUTHORIZATION_INVALID');
    }
    const expiresAtMs = Date.parse(claims.expiresAt);
    const issuedAtMs = Date.parse(claims.issuedAt);
    if (!Number.isFinite(expiresAtMs)
      || !Number.isFinite(issuedAtMs)
      || issuedAtMs > this.nowMs()
      || expiresAtMs <= this.nowMs()
      || expiresAtMs - issuedAtMs > MAX_AUTHORITY_TTL_MS) {
      return blocked('VOICE_AUTHORIZATION_EXPIRED');
    }
    if (this.consumedTokenIds.has(claims.tokenId)) return blocked('VOICE_AUTHORIZATION_REPLAYED');
    // Burn a cryptographically valid token on first presentation, including a
    // mismatched request, so it cannot be probed then replayed with other scope.
    this.consumedTokenIds.set(claims.tokenId, expiresAtMs);

    let session: AuthenticatedSession;
    try {
      session = this.adminSession(input.sessionToken, claims.tenantId);
    } catch {
      return blocked('AUTHENTICATED_TENANT_ADMIN_REQUIRED', { freshVoiceAuthorization: true });
    }
    if (session.sessionId !== claims.sessionId || session.account.id !== claims.accountId) {
      return blocked('AI_INGRESS_SESSION_BINDING_MISMATCH', {
        authenticatedAdminSession: true,
        freshVoiceAuthorization: true,
      });
    }
    const request = input.request;
    if (request.tenantId !== claims.tenantId
      || request.deviceId !== claims.deviceId
      || request.connectorId !== claims.connectorId
      || request.requestedScope !== claims.requestedScope
      || request.grantId !== claims.grantId
      || request.requestNonce !== claims.requestNonce
      || !String(request.agentId ?? '').trim()) {
      return blocked('AI_INGRESS_AUTHORITY_BINDING_MISMATCH', {
        authenticatedAdminSession: true,
        freshVoiceAuthorization: true,
      });
    }
    try {
      this.activeEnrollment(claims.enrollmentId, claims.tenantId, claims.deviceId, claims.accountId);
    } catch {
      return blocked('ENROLLED_DEVICE_PROOF_REQUIRED', {
        authenticatedAdminSession: true,
        freshVoiceAuthorization: true,
      });
    }
    try {
      this.activeGrant(claims.tenantId, claims.connectorId, claims.requestedScope, claims.grantId);
      const consumed = this.permissionRuntime.check({
        tenantId: claims.tenantId,
        connectorId: claims.connectorId,
        requestedScope: claims.requestedScope,
        consume: true,
      });
      if (!consumed.granted || consumed.grant?.grantId !== claims.grantId) {
        throw new Error('FAIL_CLOSED:APPROVED_CONNECTOR_CAPABILITY_REQUIRED');
      }
    } catch {
      return blocked('APPROVED_CONNECTOR_CAPABILITY_REQUIRED', {
        enrolledDevicePossession: true,
        authenticatedAdminSession: true,
        freshVoiceAuthorization: true,
      });
    }
    return {
      ingressAllowed: true,
      status: 'AUTHORIZED',
      reasonCode: 'ALL_BOUND_FACTORS_VERIFIED',
      authorityReceiptId: randomUUID(),
      factors: {
        approvedConnectorCapability: true,
        enrolledDevicePossession: true,
        authenticatedAdminSession: true,
        freshVoiceAuthorization: true,
      },
      voiceIsSoleAuthority: false,
      actionExecutionAuthorized: false,
      downstreamGovernanceRequired: true,
      rawAudioStored: false,
      undeclaredAiDetectionClaimed: false,
      disclosure: 'This authorizes one declared AI ingress request to enter downstream governance. It does not authorize the connector action and does not claim I can identify undeclared AI from network traffic.',
    };
  }
}

export const AI_INGRESS_AUTHORITY_CONTRACT = Object.freeze({
  defaultDeny: true,
  approvedConnectorCapabilityRequired: true,
  enrolledDevicePossessionRequired: true,
  authenticatedTenantAdminRequired: true,
  freshVoiceAuthorizationRequired: true,
  voiceCanNeverBeSoleAuthority: true,
  tokenOneUse: true,
  tokenNonceBound: true,
  tokenMaximumTtlMs: MAX_AUTHORITY_TTL_MS,
  rawAudioStored: false,
  hardwareAttestationClaimed: false,
  undeclaredAiTrafficIdentificationClaimed: false,
  downstreamExecutionStillGoverned: true,
  persistenceMode: 'RUNTIME_EPHEMERAL_FAILS_CLOSED_ON_RESTART',
  authorityTokensSurviveRestart: false,
  deviceEnrollmentsSurviveRestart: false,
  speakerAttestationIssuerConfiguredByDefault: false,
});

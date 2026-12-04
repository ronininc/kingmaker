import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  LocalKeyDiscoveryCandidate,
  LocalKeyDiscoveryLocationClass,
  LocalKeyDiscoveryResult,
  LocalKeyUseResult,
} from '../../../contracts/types.js';

const DISCOVERY_TTL_MS = 15 * 60 * 1000;
const MAX_FILE_BYTES = 256 * 1024;
const ENV_FILENAMES = new Set(['.env', '.env.local', '.env.development', '.env.production']);
const SUPPORT_BLOCKED_LOCATIONS = [
  'Browsers and saved web passwords',
  'Password managers',
  'Email, chat logs, and notes',
  'Arbitrary personal documents',
  'Whole-disk or hidden background scans',
];

type ProviderKeyHint = {
  providerHint: string;
  displayName: string;
  authFieldKey: string;
};

type InternalCandidate = {
  provider: ProviderKeyHint;
  value: string;
  maskedValue: string;
  last4: string;
  locationClass: LocalKeyDiscoveryLocationClass;
  locationLabel: string;
  sourceSummaryPlain: string;
  nextStepPlain: string;
  advancedPath?: string;
};

type StoredCandidate = InternalCandidate & {
  candidateId: string;
  expiresAt: number;
};

const discoveryStore = new Map<string, StoredCandidate>();

const ENV_PROVIDER_MAP: Record<string, ProviderKeyHint> = {
  OPENAI_API_KEY: {
    providerHint: 'openai',
    displayName: 'OpenAI',
    authFieldKey: 'apiKey',
  },
  ANTHROPIC_API_KEY: {
    providerHint: 'anthropic',
    displayName: 'Anthropic',
    authFieldKey: 'apiKey',
  },
  GROQ_API_KEY: {
    providerHint: 'groq-openai-compatible',
    displayName: 'Groq',
    authFieldKey: 'apiKey',
  },
  TOGETHER_API_KEY: {
    providerHint: 'together-openai-compatible',
    displayName: 'Together AI',
    authFieldKey: 'apiKey',
  },
};

function cleanupExpired(): void {
  const now = Date.now();
  for (const [candidateId, candidate] of discoveryStore.entries()) {
    if (candidate.expiresAt <= now) {
      discoveryStore.delete(candidateId);
    }
  }
}

function maskValue(value: string): string {
  if (value.length <= 4) return '********';
  return `********${value.slice(-4)}`;
}

function makeCandidateId(): string {
  return `disc_${crypto.randomBytes(10).toString('hex')}`;
}

function pushCandidate(
  collected: Map<string, InternalCandidate>,
  provider: ProviderKeyHint,
  value: string,
  locationClass: LocalKeyDiscoveryLocationClass,
  locationLabel: string,
  sourceSummaryPlain: string,
  advancedPath?: string,
): void {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return;
  const dedupeKey = `${provider.providerHint}:${trimmed}`;
  if (collected.has(dedupeKey)) return;
  collected.set(dedupeKey, {
    provider,
    value: trimmed,
    maskedValue: maskValue(trimmed),
    last4: trimmed.slice(-4),
    locationClass,
    locationLabel,
    sourceSummaryPlain,
    nextStepPlain: 'Choose this key only if you want Solomon to use it on this device.',
    ...(advancedPath ? { advancedPath } : {}),
  });
}

function detectProviderFromRawValue(value: string): ProviderKeyHint | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^sk-ant-/i.test(trimmed)) {
    return ENV_PROVIDER_MAP.ANTHROPIC_API_KEY;
  }
  if (/^sk-(proj-|live-|test-)?/i.test(trimmed)) {
    return ENV_PROVIDER_MAP.OPENAI_API_KEY;
  }
  return null;
}

function safeReadFile(filePath: string): string {
  if (!existsSync(filePath)) return '';
  const stats = statSync(filePath);
  if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return '';
  return readFileSync(filePath, 'utf8');
}

function scanTextForKeys(
  text: string,
  locationClass: LocalKeyDiscoveryLocationClass,
  locationLabel: string,
  collected: Map<string, InternalCandidate>,
  advancedPath?: string,
): void {
  for (const [envName, provider] of Object.entries(ENV_PROVIDER_MAP)) {
    const envRegex = new RegExp(`${envName}\\s*=\\s*["']?([^"'\r\n]+)`, 'gi');
    for (const match of text.matchAll(envRegex)) {
      pushCandidate(
        collected,
        provider,
        match[1],
        locationClass,
        locationLabel,
        `A ${provider.displayName} key was found in ${locationLabel}.`,
        advancedPath,
      );
    }
  }

  const rawTokenRegex = /\b(sk-ant-[A-Za-z0-9_\-]+|sk-(?:proj-|live-|test-)?[A-Za-z0-9_\-]{12,})\b/g;
  for (const match of text.matchAll(rawTokenRegex)) {
    const provider = detectProviderFromRawValue(match[1]);
    if (!provider) continue;
    pushCandidate(
      collected,
      provider,
      match[1],
      locationClass,
      locationLabel,
      `A likely ${provider.displayName} key was found in ${locationLabel}.`,
      advancedPath,
    );
  }
}

function candidateFiles(scope: 'quick' | 'extended'): string[] {
  const home = os.homedir();
  const cwd = process.cwd();
  const appData = process.env.APPDATA ?? '';
  const files = new Set<string>([
    path.join(cwd, '.env'),
    path.join(cwd, '.env.local'),
    path.join(cwd, 'server', '.env'),
    path.join(cwd, 'server', '.env.local'),
    path.join(cwd, 'app', '.env'),
    path.join(cwd, 'app', '.env.local'),
    path.join(home, '.openai', 'config.json'),
    path.join(home, '.openai', '.env'),
    path.join(home, '.anthropic', 'config.json'),
    path.join(home, '.anthropic', '.env'),
    path.join(appData, 'OpenAI', 'config.json'),
    path.join(appData, 'Anthropic', 'config.json'),
  ].filter(Boolean));

  if (scope === 'extended') {
    const roots = [
      path.join(home, 'Documents', 'Playground'),
      path.join(home, 'Documents', 'GitHub'),
      path.join(home, 'source', 'repos'),
    ];

    for (const root of roots) {
      if (!existsSync(root)) continue;
      for (const filePath of walkEnvFiles(root, 2)) {
        files.add(filePath);
      }
    }
  }

  return [...files];
}

function walkEnvFiles(root: string, depthRemaining: number): string[] {
  if (depthRemaining < 0 || !existsSync(root)) return [];
  const results: string[] = [];
  const entries = readdirSync(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'build') {
      continue;
    }
    const fullPath = path.join(root, entry.name);
    if (entry.isFile() && ENV_FILENAMES.has(entry.name.toLowerCase())) {
      results.push(fullPath);
      continue;
    }
    if (entry.isDirectory() && depthRemaining > 0) {
      results.push(...walkEnvFiles(fullPath, depthRemaining - 1));
    }
  }
  return results;
}

function toPublicCandidate(candidate: StoredCandidate): LocalKeyDiscoveryCandidate {
  return {
    candidateId: candidate.candidateId,
    providerHint: candidate.provider.providerHint,
    displayName: candidate.provider.displayName,
    maskedValue: candidate.maskedValue,
    last4: candidate.last4,
    authFieldKey: candidate.provider.authFieldKey,
    locationClass: candidate.locationClass,
    locationLabel: candidate.locationLabel,
    sourceSummaryPlain: candidate.sourceSummaryPlain,
    nextStepPlain: candidate.nextStepPlain,
    ...(candidate.advancedPath ? { advancedPath: candidate.advancedPath } : {}),
  };
}

export function discoverLocalApiKeys(scope: 'quick' | 'extended'): LocalKeyDiscoveryResult {
  cleanupExpired();
  const collected = new Map<string, InternalCandidate>();

  for (const [envName, provider] of Object.entries(ENV_PROVIDER_MAP)) {
    const value = process.env[envName];
    if (!value?.trim()) continue;
    pushCandidate(
      collected,
      provider,
      value,
      'process_env',
      'current runtime environment',
      `A ${provider.displayName} key is already loaded in the current Solomon runtime.`,
    );
  }

  for (const filePath of candidateFiles(scope)) {
    const text = safeReadFile(filePath);
    if (!text) continue;

    const lowered = filePath.toLowerCase();
    const locationClass: LocalKeyDiscoveryLocationClass =
      lowered.includes('\\.openai\\') || lowered.includes('\\openai\\') || lowered.includes('\\.anthropic\\') || lowered.includes('\\anthropic\\')
        ? 'supported_app_config'
        : lowered.includes('\\solomon\\') || lowered.includes('solomon_customer_runtime')
          ? 'solomon_config'
          : 'developer_env';

    const locationLabel =
      locationClass === 'supported_app_config'
        ? 'a supported app config file'
        : locationClass === 'solomon_config'
          ? 'a Solomon config file'
          : 'a local developer env file';

    scanTextForKeys(text, locationClass, locationLabel, collected, filePath);
  }

  const now = Date.now();
  const candidates = [...collected.values()]
    .map((candidate) => {
      const stored: StoredCandidate = {
        ...candidate,
        candidateId: makeCandidateId(),
        expiresAt: now + DISCOVERY_TTL_MS,
      };
      discoveryStore.set(stored.candidateId, stored);
      return toPublicCandidate(stored);
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.locationLabel.localeCompare(b.locationLabel));

  return {
    consentAccepted: true,
    scope,
    searchedLocationsPlain: [
      'Solomon config files for this install',
      'Supported OpenAI and Anthropic local config folders',
      ...(scope === 'extended' ? ['Nearby developer env files in common project folders'] : []),
      'The current runtime environment',
    ],
    blockedLocationsPlain: SUPPORT_BLOCKED_LOCATIONS,
    candidates,
    warningPlain: 'Nothing found here is sent anywhere automatically.',
    nextStepPlain: candidates.length > 0
      ? 'Pick one key to use, then test the connector before you turn it on.'
      : 'No likely key was found in the approved local places. Paste one manually or try Advanced Options.',
  };
}

export function useDiscoveredApiKey(candidateId: string): LocalKeyUseResult {
  cleanupExpired();
  const candidate = discoveryStore.get(candidateId);
  if (!candidate) {
    throw new Error('FAIL_CLOSED: This local key result is missing or has expired. Run the search again.');
  }
  discoveryStore.delete(candidateId);
  return {
    candidateId,
    providerHint: candidate.provider.providerHint,
    displayName: candidate.provider.displayName,
    authFieldKey: candidate.provider.authFieldKey,
    secretValue: candidate.value,
    maskedValue: candidate.maskedValue,
    sourceSummaryPlain: candidate.sourceSummaryPlain,
    nextStepPlain: 'Review the draft, run the test, and activate it only if Solomon says it is safe.',
  };
}


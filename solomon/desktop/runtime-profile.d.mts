// Types for the runtime profile helper (runtime-profile.mjs). The server imports the same helper
// (server/src/runtime/runtime-profile.ts) so the desktop shell, the backend and `npm run solomon:mode` agree
// on what lean and full mean.

export type RuntimeProfile = 'lean' | 'full';

export interface ProfileKnob { lean: string; full: string; when: 'live' | 'launch'; what: string }

export interface ResolvedProfile { profile: RuntimeProfile; source: 'set' | 'auto'; reason: string }

export interface ProfileOptions {
  env?: Record<string, string | undefined>;
  fileValue?: string;
  fileLookup?: (key: string) => string;
  desktop?: boolean;
  totalMemBytes?: number;
  resolved?: ResolvedProfile;
}

export interface DescribedKnob { key: string; value: string; source: 'explicit' | RuntimeProfile; when: 'live' | 'launch'; what: string }

export interface WriteProfileResult { path: string; profile: RuntimeProfile; previous: RuntimeProfile | null; changed: boolean }

export const RUNTIME_PROFILE_KEY: 'SOLOMON_RUNTIME_PROFILE';
export const RUNTIME_PROFILES: readonly RuntimeProfile[];
export const LEAN_HOST_MAX_BYTES: number;
export const PROFILE_KNOBS: Readonly<Record<string, Readonly<ProfileKnob>>>;
export function parseProfile(value: unknown): RuntimeProfile | null;
export function resolveProfile(options?: ProfileOptions): ResolvedProfile;
export function profileSetting(key: string, options?: ProfileOptions): string | undefined;
export function describeProfile(options?: ProfileOptions): ResolvedProfile & { knobs: DescribedKnob[] };
export function envTextValue(text: string, key: string): string;
export function readProfile(envPath: string): string;
export function withProfile(text: string, profile: RuntimeProfile): string;
export function writeProfile(envPath: string, profile: string): WriteProfileResult;

// Canonical, FAIL-CLOSED Clover environment/base resolution — the SINGLE source of truth for every
// Clover network call (connector-transports read/refund/write, service-action reads, connection tests).
// There is NO silent production default: an unset environment with no recognized baseUrl is REFUSED
// rather than defaulted to production; a credential declaring "sandbox" can NEVER resolve to a production
// host (and vice versa); a declared environment must match an explicit baseUrl host; and an unrecognized
// host is refused outright (never send merchant traffic to an arbitrary host). This is what lets a test
// exercise the REAL Clover path against a sandbox merchant only, with no way to accidentally hit a live one.

export interface CloverEnvironmentInput {
  /** Optional explicit base URL from a sealed credential (host is classified + validated). */
  baseUrl?: string;
  /** "sandbox" | "production" (also accepts "prod"/"live"); anything containing "sandbox" is sandbox. */
  environment?: string;
}

export interface CloverEnvironmentResolved {
  /** Scheme+host only, e.g. https://apisandbox.dev.clover.com (for callers that append their own /v3 path). */
  host: string;
  /** Versioned API base, e.g. https://apisandbox.dev.clover.com/v3 (for callers that append /merchants/...). */
  base: string;
  environment: 'sandbox' | 'production';
}

export interface CloverEnvironmentError {
  code:
    | 'CLOVER_ENVIRONMENT_REQUIRED'
    | 'CLOVER_ENV_MISMATCH'
    | 'CLOVER_BASEURL_UNPARSEABLE'
    | 'CLOVER_BASEURL_UNRECOGNIZED_HOST';
  error: string;
}

const SANDBOX_HOSTS = new Set(['apisandbox.dev.clover.com', 'sandbox.dev.clover.com']);
const PRODUCTION_HOSTS = new Set(['api.clover.com']);
const CANONICAL_SANDBOX_HOST = 'https://apisandbox.dev.clover.com';
const CANONICAL_PRODUCTION_HOST = 'https://api.clover.com';

export function isCloverEnvironmentError(
  result: CloverEnvironmentResolved | CloverEnvironmentError,
): result is CloverEnvironmentError {
  return 'error' in result;
}

export function resolveCloverEnvironment(
  input: CloverEnvironmentInput,
): CloverEnvironmentResolved | CloverEnvironmentError {
  const declared = String(input.environment ?? '').trim().toLowerCase();
  const wantsSandbox = declared.includes('sandbox');
  const wantsProduction = ['production', 'prod', 'live'].includes(declared);

  let urlEnv: 'sandbox' | 'production' | undefined;
  let urlHost: string | undefined;
  if (input.baseUrl && input.baseUrl.trim()) {
    let host: string;
    try {
      host = new URL(input.baseUrl).host.toLowerCase();
    } catch {
      return { code: 'CLOVER_BASEURL_UNPARSEABLE', error: 'The Clover baseUrl is not a valid URL.' };
    }
    if (SANDBOX_HOSTS.has(host)) {
      urlEnv = 'sandbox';
      urlHost = `https://${host}`;
    } else if (PRODUCTION_HOSTS.has(host)) {
      urlEnv = 'production';
      urlHost = `https://${host}`;
    } else {
      return {
        code: 'CLOVER_BASEURL_UNRECOGNIZED_HOST',
        error: `"${host}" is not a known Clover host; refusing rather than sending merchant traffic to an arbitrary host.`,
      };
    }
  }

  // A declared environment must MATCH an explicit baseUrl host — a "sandbox" credential can never carry
  // a production URL, and vice versa.
  if (urlEnv && ((wantsSandbox && urlEnv !== 'sandbox') || (wantsProduction && urlEnv !== 'production'))) {
    return {
      code: 'CLOVER_ENV_MISMATCH',
      error: `environment="${declared}" but baseUrl points at ${urlEnv}. Refusing so a sandbox credential can never reach production (or vice versa).`,
    };
  }

  let environment: 'sandbox' | 'production';
  let host: string;
  if (wantsSandbox) {
    environment = 'sandbox';
    host = urlEnv === 'sandbox' && urlHost ? urlHost : CANONICAL_SANDBOX_HOST;
  } else if (wantsProduction) {
    environment = 'production';
    host = urlEnv === 'production' && urlHost ? urlHost : CANONICAL_PRODUCTION_HOST;
  } else if (urlEnv && urlHost) {
    environment = urlEnv;
    host = urlHost;
  } else {
    return {
      code: 'CLOVER_ENVIRONMENT_REQUIRED',
      error: 'Set the Clover credential\'s "environment" to "sandbox" or "production" (or a recognized Clover baseUrl). There is no silent production default — this stops a test from writing to a real merchant.',
    };
  }

  return { host, base: `${host}/v3`, environment };
}

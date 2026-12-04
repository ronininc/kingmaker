import type { NextFunction, Request, Response } from 'express';
import type { OperatorAuthState } from '../../../contracts/types.js';
import { getAuthBootstrapStatus } from '../storage/auth-accounts.js';
import { resolveLoginMode, type LoginMode } from './sovereign-local-session.js';

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

/**
 * Login copy, per login mode — the single source. The first-run "Current Safety" line, the owner
 * disclosure's sign-in sentence, the startup log and every surface that prints operatorAuth.message
 * read it from here, so no screen can say "no password on this machine" while another says "Solomon
 * requires login" (the contradiction the fresh-install Mac audit saw in sovereign-loopback mode).
 */
export const LOGIN_MODE_COPY: Record<LoginMode, { accountReady: string; accountMissing: string; ownerSignIn: string }> = {
  'sovereign-loopback': {
    accountReady: 'Owner access is on. On this machine the owner is signed in automatically, without a password; any other device must sign in.',
    accountMissing: 'No owner account exists yet. Solomon creates it on first launch; on this machine the owner is signed in automatically, without a password.',
    ownerSignIn: 'You sign in on this machine without a password.',
  },
  'login-required': {
    accountReady: 'Account authentication is on. Solomon requires login for protected access, on this machine too.',
    accountMissing: 'No ROOT account exists yet. The owner must create admin credentials before protected access is available.',
    ownerSignIn: 'This install requires a password sign-in, on this machine too (SOLOMON_REQUIRE_LOGIN or a public deployment).',
  },
};

export function resolveOperatorAuthState(env: NodeJS.ProcessEnv = process.env): OperatorAuthState {
  const bootstrap = getAuthBootstrapStatus();
  const configured = bootstrap.hasRootAccount;
  const loginMode = resolveLoginMode(env);
  const copy = LOGIN_MODE_COPY[loginMode];

  return {
    status: configured ? 'ENFORCED' : 'LOCAL_WARNING',
    configured,
    enforced: configured,
    localOnlyWarning: !configured,
    loginMode,
    message: configured ? copy.accountReady : copy.accountMissing,
    ownerSignInPlain: copy.ownerSignIn,
    warningFlags: unique(configured ? ['ACCOUNT_AUTH_ENFORCED'] : ['ADMIN_BOOTSTRAP_REQUIRED']),
  };
}

export function operatorAuthMiddleware(_req: Request, _res: Response, next: NextFunction): void {
  next();
}


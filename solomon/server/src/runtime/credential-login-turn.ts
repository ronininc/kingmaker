import { proposeCredentialLogin, resolveCredentialLoginConfirmation } from './credential-login-voice-command.js';
import { registerOneTimeApproval } from './credential-access-gate.js';
import { loginWithVaultCredential } from './governed-browser-write-runtime.js';

// Glue between the spoken login command and the gated injection lane, kept OUT of the
// 1000-line turn so it stays testable. Decision is SYNCHRONOUS (so the turn can speak
// immediately); the actual sign-in runs in the background via the returned `execute`
// thunk (a browser login can take tens of seconds — the turn must not block on it).

export type CredentialLoginDispatch = (input: {
  service: string; account?: string; tenantId: string; userId: string; actionConfirmed: boolean; approvalId: string;
}) => Promise<{ status: string; reason: string }>;

const defaultDispatch: CredentialLoginDispatch = (input) => loginWithVaultCredential(input);

export interface CredentialLoginTurnPlan {
  handled: boolean;                 // did the login lane claim this turn?
  spoken: string | null;
  service?: string;
  execute?: () => Promise<{ status: string; reason: string; service: string }>; // present only for a confirmed login
}

export function spokenForLoginResult(service: string, status: string, reason: string): string {
  switch (status) {
    case 'LIVE': return `Signed into ${service}.`;
    case 'NO_CREDENTIAL': return `I don't have a saved login for ${service}. Add it to the vault first.`;
    case 'GATE_DENIED': return `I can't sign into ${service} yet: ${reason}`;
    case 'BROWSER_UNAVAILABLE': return `The sign-in browser isn't available, so I couldn't sign into ${service}.`;
    default: return `I couldn't sign into ${service}. ${reason}`;
  }
}

/** Decide what the login lane should do this turn. Confirmation is resolved FIRST (a bare
 *  "yes" carries no login intent of its own), then a fresh login proposal. */
export function planCredentialLoginTurn(input: {
  conversationId: string; transcript: string; tenantId: string; userId: string; dispatch?: CredentialLoginDispatch;
}): CredentialLoginTurnPlan {
  const dispatch = input.dispatch ?? defaultDispatch;

  const confirm = resolveCredentialLoginConfirmation(input.conversationId, input.transcript);
  if (confirm.status === 'CONFIRMED') {
    const { service, account, approvalId } = confirm;
    return {
      handled: true,
      service,
      spoken: `Signing into ${service} now.`,
      execute: async () => {
        // The vocal "yes" IS the operator approval for THIS action.
        registerOneTimeApproval({ tenantId: input.tenantId, userId: input.userId, approvalId });
        const r = await dispatch({ service, account, tenantId: input.tenantId, userId: input.userId, actionConfirmed: true, approvalId });
        return { status: r.status, reason: r.reason, service };
      },
    };
  }
  if (confirm.status === 'CANCELLED' || confirm.status === 'EXPIRED') return { handled: true, spoken: confirm.spoken };
  if (confirm.status === 'NEEDS_OWNER') return { handled: true, spoken: confirm.spoken }; // [WP1] owner gate: no execute thunk

  const prop = proposeCredentialLogin(input.conversationId, input.transcript);
  if (prop.status === 'NOT_A_LOGIN') return { handled: false, spoken: null };
  return { handled: true, service: (prop as { service?: string }).service, spoken: (prop as { spoken?: string }).spoken ?? null };
}
